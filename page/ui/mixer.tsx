// The panel's Lanes: the lanes in view side by side, as a mixer's channels.
// Each group's lanes shown, busiest first, with their figures in view, a
// meter against the group's busiest, their S and ×.

import type { ComponentChildren } from "preact";
import {
  D,
  RT,
  S,
  cD,
  cF,
  cS,
  callCount,
  cap,
  commitsBy,
  counted,
  maxDur,
  nowRel,
  prsBy,
  relBy,
  repoNames,
  sessCalls,
} from "../data.ts";
import { fmtUsd, fmtWork, lowerBound } from "../format.ts";
import { MAC } from "../dom.ts";
import { state } from "../state.ts";
import { sessionName } from "../search.ts";
import {
  callsIn,
  itemKey,
  repoBusy,
  repoKey,
  shownItem0,
  shownRepo0,
  shownSession0,
  soloClick,
  soloOn,
  soloed,
} from "../lanes.ts";
import { groupNames, openGroup } from "../draw.ts";
import { pick } from "../picks.ts";
import { goTo, sessionWork } from "../panel.ts";
import { setHiddenMany } from "../stats.ts";
import { Section, keepFocus } from "./parts.tsx";
import { openColors } from "./colors.tsx";

const MIX_MAX = 10;

/** A lane, as a channel: its key, what opens it, its name, its level in
 * view, which the meter shows, and its figures. */
interface Channel {
  key: string;
  go: string;
  i: number;
  name: string;
  level: number;
  figs: ComponentChildren[];
}

/** `parts` with `sep` between them, each run of text one string: one text
 * node, as the figures always were. */
function joined(parts: ComponentChildren[], sep: string) {
  const out: ComponentChildren[] = [];
  const add = (y: ComponentChildren) => {
    const last = out.at(-1);
    if (typeof y === "string" && typeof last === "string") out[out.length - 1] = last + y;
    else out.push(y);
  };
  parts.forEach((x, j) => {
    if (j) add(sep);
    add(x);
  });
  return out;
}

const failed = (n: number) => <span key="bad" class="bad">{`${n.toLocaleString()} failed`}</span>;

/** Each group's lanes shown with something in the range `a`–`b`: its key,
 * title, channels and what they are sorted by. A lane a solo leaves out
 * stays, dimmed, for its S to bring back. */
function groups(a: number, b: number): [g: string, title: string, rows: Channel[], by: string][] {
  const out: [string, string, Channel[], string][] = [];
  const ss: number[] = [];
  S.forEach((x, i) => {
    if (shownSession0(i) && x.a <= b && x.b >= a) ss.push(i);
  });
  out.push([
    "sessions",
    "Sessions",
    ss.map((i) => {
      const w = sessionWork(i, a, b),
        n = callsIn(sessCalls[i], a, b);
      return {
        key: "s:" + S[i].id,
        go: "s",
        i,
        name: sessionName(i),
        level: w.work,
        figs: [
          fmtWork(w.work),
          callCount(i, n),
          ...(w.failed ? [failed(w.failed)] : []),
          ...(w.cost ? [fmtUsd(w.cost)] : []),
        ],
      };
    }),
    "worktime",
  ]);
  const rs: number[] = [];
  repoNames.forEach((x, r) => {
    if (shownRepo0(r) && repoBusy(r, a, b)) rs.push(r);
  });
  out.push([
    "repos",
    "Repositories",
    rs.map((r) => {
      const c = (commitsBy[r] || []).filter((i) => D.commits[i][0] >= a && D.commits[i][0] <= b).length;
      const prs = (prsBy[r] || []).filter((i) => {
        const x = D.prs[i];
        return x.a <= b && (x.m ?? x.c ?? nowRel) >= a;
      });
      const m = prs.filter((i) => D.prs[i].m != null && D.prs[i].m >= a && D.prs[i].m <= b).length;
      const l = (relBy[r] || []).filter((i) => D.releases[i].t >= a && D.releases[i].t <= b).length;
      const figs = [
        ...(c ? [counted(c, "commit")] : []),
        ...(prs.length ? [counted(prs.length, "pull request") + (m ? ` (${m.toLocaleString()} merged)` : "")] : []),
        ...(l ? [counted(l, "release")] : []),
      ];
      return { key: repoKey(r), go: "g", i: r, name: repoNames[r], level: repoBusy(r, a, b), figs };
    }),
    "activity",
  ]);
  RT.forEach((t, rt) => {
    const its: number[] = [];
    t.items.forEach((it, i) => {
      if (it.c != null && shownItem0(t, i) && it.c <= b && (it.d ?? it.l ?? it.c) >= a) its.push(i);
    });
    out.push([
      t.key,
      cap(t.many),
      its.map((i) => {
        const list = t.itemCalls[i],
          n = callsIn(list, a, b);
        let bad = 0;
        for (let j = lowerBound(list, a - maxDur, (x) => cS[x]); j < list.length && cS[list[j]] <= b; j++)
          if (cF[list[j]] & 2 && cS[list[j]] + cD[list[j]] >= a) bad++;
        return {
          key: itemKey(t, i),
          go: "m" + rt,
          i,
          name: t.items[i].n,
          level: n,
          figs: [counted(n, "call"), ...(bad ? [failed(bad)] : [])],
        };
      }),
      "calls",
    ]);
  });
  return out.filter((g) => g[2].length);
}

/** Opens a channel's lane: a session or a resource in a view of its own; a
 * repository's lane is shown on the timeline, as a search result does. */
function open(r: Channel) {
  if (r.go === "s") pick("session", r.i);
  else if (r.go[0] === "m") pick("item", r.i, false, +r.go.slice(1));
  else goTo(r.go, r.i);
}

/** Opens the colours of a channel's lane under its name, `name`: a
 * right-click on it does, and the context menu's key or ⇧F10. */
function colours(r: Channel, name: HTMLElement) {
  const at = name.getBoundingClientRect();
  openColors(r.key, at.left, at.bottom, name, name);
}

/** A channel: its name, which opens it, or its colours, its S and ×, its
 * meter against `top`, and its figures. */
function Strip({ g, r, top }: { g: string; r: Channel; top: number }) {
  const [one, many] = groupNames(g),
    on = soloed(g) && state.solo[g].has(r.key),
    safe = state.soloSafe.has(r.key);
  return (
    <div class={soloOn(g, r.key) ? "mix" : "mix off"}>
      <button
        class="plain nm"
        data-mgo={r.go}
        data-i={r.i}
        title={`Open this ${one}`}
        onClick={(e) => keepFocus(e.currentTarget, r.go === "g" ? "same" : "other", () => open(r))}
        onContextMenu={(e) => {
          e.preventDefault();
          colours(r, e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
          e.preventDefault();
          colours(r, e.currentTarget);
        }}
      >
        {r.name}
      </button>
      <button
        class={"mb" + (on ? " on" : "") + (safe ? " safe" : "")}
        aria-pressed={on}
        data-mg={g}
        data-mk={r.key}
        title={`Solo: show only this ${one} among the ${many}; ${MAC ? "⌘" : "Ctrl"}-click to add it, ${MAC ? "⌥" : "Alt"}-click for solo safe`}
        onClick={(e) =>
          keepFocus(e.currentTarget, "same", () => {
            openGroup(g);
            soloClick({ g, key: r.key }, e);
          })
        }
      >
        S
      </button>
      <button
        class="mb"
        data-mh={r.key}
        title={`Mute: hide this ${one}, as its ×; “Hidden” at the top brings it back`}
        onClick={(e) => keepFocus(e.currentTarget, "same", () => setHiddenMany([r.key], true))}
      >
        ×
      </button>
      <span class="lv">
        <i style={{ width: `${Math.max(r.level ? 2 : 0, (r.level / top) * 100)}%` }} />
      </span>
      <span class="fg">{joined(r.figs, " · ")}</span>
    </div>
  );
}

/** The lanes with something in the range `a`–`b`, as a mixer's channels. */
export function Mixer({ a, b }: { a: number; b: number }) {
  const gs = groups(a, b);
  return (
    <Section
      id="mixer"
      title="Lanes"
      tip="Each lane in view, as a mixer's channels: its figures in view and a meter against its group's busiest, with its S and ×"
    >
      {gs.length ? (
        gs.map(([g, title, rows, by]) => {
          rows.sort((x, y) => y.level - x.level);
          const top = rows[0].level || 1;
          return (
            <div class="mixg" key={g}>
              <div class="mixh">
                {`${title} · ${rows.length.toLocaleString()} `}
                <span class="meta">{`by ${by}`}</span>
              </div>
              {rows.slice(0, MIX_MAX).map((r) => (
                <Strip key={r.key} g={g} r={r} top={top} />
              ))}
              {rows.length > MIX_MAX && (
                <p class="meta">{`And ${(rows.length - MIX_MAX).toLocaleString()} quieter.`}</p>
              )}
            </div>
          );
        })
      ) : (
        <p class="meta">None in view.</p>
      )}
    </Section>
  );
}
