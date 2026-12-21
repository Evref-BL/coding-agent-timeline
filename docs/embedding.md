# Embed the timeline

Show CAT's timeline in another application, whole or in parts. It uses the
standalone page's drawing code, controls and styles. No iframe is required.

## The whole timeline

```ts
import { mountTimeline } from "@evref-bl/coding-agent-timeline/viewer";

const timeline = mountTimeline(container, {
  data: dataset,
  theme: "system",
  onSelect: (selection) => {
    if (selection) openRelatedEvidence(selection.ref);
  },
});
timeline.select(reference);
const view = timeline.getView();
timeline.setView({ ...view, from: view.to - 3600 });
timeline.setTheme("dark");
// When the host removes its view:
timeline.destroy();
```

The container must be empty, and the host gives it its width and height.

## Its parts, where the host wants them

One timeline can show its parts in separate elements of the host's layout.
They are one timeline: a range picked in the header moves the timeline, a
click on the timeline opens the panel, and keys work in any of them.

```ts
import { createTimeline } from "@evref-bl/coding-agent-timeline/viewer";

const timeline = createTimeline({
  data: dataset,
  onSelect,
  surfaces: { header: top, timeline: main, panel: side },
});
// Later, a part the host opens on demand, and closes:
timeline.mount("strip", stripElement);
timeline.unmount("strip");
```

The surfaces are:

| Surface    | Shows                                         | Its element         |
| ---------- | --------------------------------------------- | ------------------- |
| `page`     | All of the below, in CAT's own layout         | sized by the host   |
| `header`   | The title, the totals and the toolbar         | as tall as it needs |
| `counts`   | The counts of what is in view                 | as tall as it needs |
| `legend`   | The marks, to show or hide                    | as tall as it needs |
| `strip`    | The range strip, the whole period at a glance | as tall as it needs |
| `timeline` | The lanes and their calls, with Align         | sized by the host   |
| `panel`    | What is in view, found or selected            | sized by the host   |

`timelineSurfaces` lists them. A surface shows in one element at a time,
and `page` shows alone. The host gives each element its width, and the
height of those it sizes. Give the elements in `surfaces` when they exist
as the timeline is made, as after a React render; `mount` adds one later.
`unmount(surface)` takes one out, as the host does before it removes the
surface's element; the function `mount` answers does the same. A surface
not shown still works: without the panel, the host shows the selection
`onSelect` gives it. A dialog or box the timeline had open closes as a
surface goes, as it would on a page left.

Leave room under the header: its toolbar's boxes open below it.

In React, make the timeline in the effect of the component that renders
the elements, and destroy it in its cleanup. Data the timeline refuses
throws from `replaceData` and leaves the timeline as it was: say so beside
it rather than letting the effect throw, which would unmount the component.

```tsx
function AgentTimeline({ data }: { data: unknown }) {
  const main = useRef<HTMLDivElement>(null),
    side = useRef<HTMLDivElement>(null),
    timeline = useRef<Timeline | null>(null),
    shown = useRef(data),
    [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    timeline.current = createTimeline({
      data: shown.current,
      surfaces: { timeline: main.current, panel: side.current },
    });
    return () => timeline.current?.destroy();
  }, []);
  useEffect(() => {
    if (data === shown.current) return;
    shown.current = data;
    try {
      timeline.current?.replaceData(data);
      setRefused(null);
    } catch (error) {
      setRefused(String(error));
    }
  }, [data]);
  return (
    <>
      {refused && <p role="alert">{refused}</p>}
      <div className="split">
        <div ref={main} />
        <div ref={side} />
      </div>
    </>
  );
}
```

## Data

`data` follows [the page's contract](data.md), such as the `.data.json` CAT
writes. The timeline validates it before changing the host. Invalid
structure throws; lenient text handling is the same as `open`. The separate
`@evref-bl/coding-agent-timeline/data` entry exposes `readData`,
`dataVersion` and the `PageData` type. Neither entry reads files, serves
MCP or runs agents.

`replaceData(next)` shows new data in place. The preferences stay (hidden
lanes, their order, heights and colours, markers, saved views, folds), as
they do when CAT's page reloads. So does what the person set up: the
project, the lanes soloed, the groups opened, the search, the range, where
the lanes and the panel were scrolled, and the focus. The selection stays
where the new data still has it. It answers the view it shows, whose `ref`
is null when the selection is gone. Data it refuses, or a timeline that
fails to start on it, leaves everything as it was, preferences included.
Give it each new snapshot of a dataset that grows: it rebuilds the view
each time, in about 70 ms for 500 sessions. The new data's elements are in
the surfaces when it returns, but what the person saw stays over them until
they are drawn, a few frames later: nothing blinks or jumps, and the tip
under the mouse shows again.

New data closes what the person has open: a popover such as Export, a
dialog, Align, the film. The replay stays open where it was. With `live`, a
data set that grows with the present, the replay that reached the present
keeps up with it. `onBusy` receives true
when one opens, the film the data opens on included, and false when none is
left. It is told once the timeline's own work is done, so a host can keep
its new data until then, and give it from the callback:

```ts
let busy = false,
  waiting: unknown = null;
const timeline = createTimeline({
  data: dataset,
  onBusy(now) {
    busy = now;
    if (busy || !waiting) return;
    timeline.replaceData(waiting);
    waiting = null;
  },
});
function update(data: unknown) {
  if (busy) waiting = data;
  else timeline.replaceData(data);
}
```

## Selection and view

`select(ref)` opens an existing reference, returning false if it cannot
resolve it. `onSelect` receives `{ ref }`, or null when selection is cleared,
when a user changes the selected reference. `select`, `setView` and
`replaceData` do not notify the callback, so hosts can synchronize views
without echoing their own updates: `replaceData` answers the view instead. Hosts with several timelines can bind
their dataset identity in each one's callback.

`getView()` returns `{ from, to, ref }`: absolute seconds since 1970 and the
selected reference, or null. `setView(view)` applies the range and selection.
The range must be finite and at least one minute; CAT keeps it within its
navigable bounds. This captures selection/range, not every filter or marker.
Where `ref` is what is already selected, only the range moves: the lanes stay
where they were scrolled, and the person's search stays.
`onView` receives the view once the person has changed its range, as a drag
or a zoom rests. Like `onSelect`, it is not called for what the host sets.

`theme` and `setTheme` accept `system`, `light` and `dark`. `theme` is the one the timeline starts with; the header's theme button changes it as on CAT's page, and `setTheme` sets it again.

## A time of the host's

A host that shows one moment beside the timeline, as a chart's cursor or a
recording's position, can show it on the timeline too:

```ts
const timeline = createTimeline({
  data: dataset,
  surfaces: { strip, timeline: main },
  onTime: (time) => show(time),
});
function show(time: number) {
  drawMoment(time);
  timeline.setTime(time);
}
```

- `setTime(time)`, in seconds since 1970, shows a line down the lanes, with
  its time on the time axis, and on the range strip. It keeps its time as the
  view moves and as `replaceData` brings new data. The range does not follow
  it: where the line leaves the view, `setView` brings it back. Align, whose
  lanes each start at their own time, covers it. `setTime(null)` takes it
  away.
- `onTime` receives the time the person presses on the time axis, then each
  one they drag to. The line moves only as the host gives it to `setTime`.
  A double-click there still adds a marker, and gives its time first. No key
  gives a time, so offer a control of the host's for it, such as buttons.
  Without `onTime`, a drag on the axis moves the view, as it does on the
  lanes.

## Isolation and cleanup

Each surface is an element of its own in the host's element, with an open
shadow root. Constructed stylesheets and container queries keep styling and
narrow layouts local to it, including hosts with `style-src 'self'`.

Timelines have independent data, state and in-memory preferences. They leave
host routing, history and storage alone. Browser-history controls are
inactive in an embed; hosts can keep selection history through the callback
and `select`. Shortcuts apply inside the active timeline. Keys it consumes
stop before bubbling to host shortcuts; unhandled keys remain available to
the host.

`destroy()` unmounts the surfaces and releases owned listeners, observers,
timers and animation frames. Calling it twice is safe; other methods throw
afterward. Each surface's element is removed, leaving the host's elements
usable for another timeline or ordinary content. Initialization failure
also removes them; cleanup errors retain the original failure as their
cause.

Export uses CAT's standalone template with its existing filtering and offline
script policy. The exported file runs independently of the host, and shares
with no service: **Copy a link** is the standalone page's. The exporter
decodes its compressed template on demand. Embedded Preview mounts the exported
dataset in a separate timeline with in-memory state, so it works under
`script-src 'self'`, opens external links, and leaves host storage alone.
The standalone page keeps its existing iframe preview. Browser validation has
private interpreter configuration: it neither probes dynamic code execution
nor changes the host's Zod settings.
