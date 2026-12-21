import { createCore } from "cat:core";
import { shell, style } from "cat:shell";
import { packedTemplate, policy } from "cat:template";
import { environment, memory, type Environment, type StoragePort } from "./environment.ts";
import { fromBase64, inflate, pack } from "./packing.ts";
import { readData, type PageData } from "./data.ts";
import { Regions, SURFACES, shadow, type Mount } from "./surfaces.ts";
import {
  THEME_KEY,
  type Timeline,
  type TimelineOptions,
  type TimelineSurface,
  type TimelineTheme,
  type TimelineView,
  type Core,
} from "./contracts.ts";
export type { Timeline, TimelineOptions, TimelineSurface, TimelineTheme, TimelineView } from "./contracts.ts";

/** The surfaces a host can mount, `page` first. */
export const timelineSurfaces: readonly TimelineSurface[] = SURFACES;

let exportTemplate: Promise<string> | undefined;
function validTheme(theme: TimelineTheme) {
  if (!["system", "light", "dark"].includes(theme)) throw new Error(`Unknown timeline theme: ${theme}`);
}
function validData(data: unknown): PageData {
  const read = readData(data);
  if (read.problems) throw new Error(`Invalid timeline data:\n${read.problems.join("\n")}`);
  return read.data;
}
function emptyHost(container: HTMLElement) {
  if (container.childNodes.length || container.shadowRoot) throw new Error("Mount the timeline in an empty element");
}
/** Two surfaces of one instance never hold the same region. */
function allowed(name: TimelineSurface, mounted: Iterable<TimelineSurface>) {
  if (!SURFACES.includes(name)) throw new Error(`Unknown timeline surface: ${String(name)}`);
  for (const other of mounted)
    if (other === name || other === "page" || name === "page")
      throw new Error(`The timeline's ${name} cannot show while its ${other} does`);
}
const shellNodes = (doc: Document) => {
  // Only the package's static, build-owned shell is parsed. Dataset text is
  // rendered by Preact, never interpolated into this markup.
  // oxlint-disable-next-line eslint/no-restricted-properties -- only the build-owned shell, never data or caller markup
  const parsed = new DOMParser().parseFromString(shell, "text/html");
  return Array.from(parsed.body.childNodes, (node) => doc.importNode(node, true));
};

/** Whether two views have the same range in view. */
const sameRange = (a: TimelineView, b: { from: number; to: number }) => a.from === b.from && a.to === b.to;

/** Where a core keeps preferences: the instance's, which outlive it. */
interface Prefs {
  storage: StoragePort;
  session: StoragePort;
}

/** One core over one dataset, in the instance's surfaces. */
interface Generation {
  regions: Regions;
  env: Environment;
  core: Core | null;
}

/** Mount the whole timeline into an empty element. The host owns navigation;
 * destroy releases this viewer. */
export function mountTimeline(host: HTMLElement, options: Omit<TimelineOptions, "surfaces">): Timeline {
  return createTimeline({ ...options, surfaces: { page: host } });
}

/** A timeline over `options.data`, whose surfaces a host places where it
 * wants them: in `options.surfaces` at once, or later with `mount`. */
export function createTimeline(options: TimelineOptions): Timeline {
  if (options.theme != null) validTheme(options.theme);
  const first = validData(options.data);
  const initial = Object.entries(options.surfaces ?? {}).filter(
    (entry): entry is [TimelineSurface, HTMLElement] => entry[1] != null,
  );
  const names: TimelineSurface[] = [];
  for (const [name, container] of initial) {
    allowed(name, names);
    emptyHost(container);
    names.push(name);
  }
  if (new Set(initial.map(([, container]) => container)).size !== initial.length)
    throw new Error("Each timeline surface needs an element of its own");
  const doc = initial[0]?.[1].ownerDocument ?? globalThis.document;
  const win = doc?.defaultView;
  if (!win) throw new Error("The timeline needs a document with a window");
  if (initial.some(([, container]) => container.ownerDocument !== doc))
    throw new Error("A timeline's surfaces share one document");
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(style);

  // What outlives a core it replaces: the preferences, the surfaces, the
  // host's callback and theme.
  let prefs: Prefs = { storage: memory(), session: memory() };
  // The host's theme is the one the person starts with.
  if (options.theme && options.theme !== "system") prefs.storage.setItem(THEME_KEY, options.theme);
  const mounted = new Map<TimelineSurface, Mount & { release: () => void }>();
  let notify = options.onSelect,
    notifyView = options.onView,
    notifyTime = options.onTime,
    notifyBusy = options.onBusy,
    // Whether the core has something open, and what the host was last told.
    busy = false,
    told = false,
    alive = true,
    programmatic = 0,
    ref: string | null = null,
    // The range the host knows, and the time it shows.
    known = { from: 0, to: 0 },
    time: number | null = null;
  let now: Generation | null = null;
  // The core before new data, still in sight over the new one: covers over
  // the surfaces hold its regions until the new core has drawn what it
  // draws after it starts. Then the covers go, all at once.
  let before: { old: Generation; covers: Mount[]; cancel: () => void } | null = null;
  // Where the mouse rests over a surface, in the page's pixels.
  let pointer: [x: number, y: number] | null = null;
  // The host hears of it as soon as the core's own work is done, before a
  // task of the host's can replace the data: a dialog that opens as a popover
  // closes is no change, and the host may replace the data as it hears.
  const tellBusy = () =>
    win.queueMicrotask(() => {
      if (!alive || busy === told) return;
      told = busy;
      notifyBusy?.(told);
    });

  const live = (): Generation & { core: Core } => {
    if (!alive || !now?.core) throw new Error("The timeline has been destroyed");
    return now as Generation & { core: Core };
  };
  const apply = <T>(action: () => T): T => {
    const before = now?.core?.getView();
    programmatic++;
    try {
      return action();
    } finally {
      programmatic--;
      // A range the host sets is no news to it; one the person set before,
      // and that this left in view, still is.
      const after = now?.core?.getView();
      if (after && !(before && sameRange(before, after))) known = after;
    }
  };

  /** A surface's element in `container`, with what the instance listens
   * for on it: whatever core holds its region. */
  const open = (name: TimelineSurface, container: HTMLElement) => {
    const mount = shadow(doc, sheet, name);
    // Activate the surface when a press on its canvas finds the focus
    // outside it, without taking it from a field already in it.
    const press = (event: Event) => {
      if ((event.target as Element).tagName === "CANVAS" && !mount.root.activeElement)
        mount.body.focus({ preventScroll: true });
    };
    // Past the shadow root, after the core's own keys: a key the timeline
    // used, or one typed in its fields, stops before host shortcuts.
    const keys = (event: KeyboardEvent) => {
      const target = event.composedPath()[0] as HTMLElement;
      const editing = target.matches?.("input, textarea, select, [contenteditable=true]");
      const typing = editing && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== "Tab";
      const control = target.closest?.("button, [role=button]") && ["Enter", " "].includes(event.key);
      if (event.defaultPrevented || typing || control || (event.key === "Escape" && now?.env.modal()))
        event.stopPropagation();
    };
    // Where the mouse rests, for the core that new data brings to show what
    // is under it: it has not seen the mouse move.
    const point = (event: Event) => {
      const { isTrusted, pointerType, clientX, clientY } = event as PointerEvent;
      if (isTrusted && pointerType === "mouse") pointer = [clientX, clientY];
    };
    mount.root.addEventListener("pointermove", point);
    mount.owner.addEventListener("pointerleave", () => (pointer = null));
    mount.root.addEventListener("pointerdown", press);
    mount.owner.addEventListener("keydown", keys);
    container.append(mount.owner);
    // The listeners go with the element, which nothing else holds.
    const release = () => mount.owner.remove();
    return Object.assign(mount, { release });
  };

  /** A core over `data`, placed in `onto`, keeping its preferences in
   * `kept`; on failure, nothing of it stays. */
  const start = (data: PageData, onto: readonly Mount[], kept: Prefs): Generation => {
    const regions = new Regions(doc, sheet, shellNodes(doc));
    const env = environment({
      data,
      roots: regions,
      storage: kept.storage,
      session: kept.session,
      live: options.live,
      preview(container, given) {
        // In the theme the person chose.
        const theme = (kept.storage.getItem(THEME_KEY) ?? "system") as TimelineTheme;
        const nested = mountTimeline(container, { data: given, theme });
        return () => nested.destroy();
      },
      async exportPage(given) {
        const packed = await pack(JSON.stringify(given));
        const template = await (exportTemplate ??= inflate(fromBase64(packedTemplate)));
        return template.replace("/*POLICY*/", () => policy).replace("/*DATA*/", () => packed);
      },
    });
    const made: Generation = { regions, env, core: null };
    try {
      for (const mount of onto) regions.place(mount);
      made.core = createCore(env);
      env.selectionChanged = () => {
        if (now !== made) return;
        const next = made.core!.getView().ref;
        if (next === ref) return;
        ref = next;
        if (!programmatic) notify?.(ref ? { ref } : null);
      };
      env.viewSettled = () => {
        if (now !== made) return;
        const view = made.core!.getView();
        if (sameRange(view, known)) return;
        known = view;
        notifyView?.(view);
      };
      env.timeAsked = notifyTime ? (at) => notifyTime?.(at) : null;
      env.busyChanged = (open) => {
        if (now !== made) return;
        busy = open;
        tellBusy();
      };
      made.core.setTime(time);
      return made;
    } catch (error) {
      try {
        retire(made);
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "Timeline initialization and cleanup failed", { cause: error });
      }
      throw error;
    }
  };
  /** Releases a core and takes its regions out of the surfaces. */
  const retire = (generation: Generation) => {
    const failures: unknown[] = [];
    try {
      generation.env.destroy();
    } catch (error) {
      failures.push(error);
    }
    for (const mount of generation.regions.surfaces)
      try {
        generation.regions.unplace(mount);
      } catch (error) {
        failures.push(error);
      }
    generation.core = null;
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Could not release all timeline resources");
  };

  /** An element over `mount`'s, of its size and in its place, to show what
   * `mount` showed; it takes no pointer and no focus, and queries do not
   * reach into it. It is in `mount`'s own shadow root: the host's element
   * gains no child. Made while the region is still in `mount`: a strip is
   * as tall as what it holds. */
  const coverOf = (mount: Mount): Mount => {
    const made = shadow(doc, sheet, mount.name, "closed"),
      box = mount.owner.getBoundingClientRect(),
      { style } = made.owner;
    made.owner.inert = true;
    style.cssText = `position:absolute;left:0;top:0;margin:0;width:${box.width}px;height:${box.height}px;pointer-events:none`;
    mount.root.append(made.owner);
    const at = made.owner.getBoundingClientRect();
    style.left = `${box.left - at.left}px`;
    style.top = `${box.top - at.top}px`;
    return made;
  };
  /** Calls `done` once a core just started has drawn what it draws after it
   * starts: its effects run after the next frame, and what they change shows
   * in the one after. Answers what stops the wait. */
  const afterDrawn = (done: () => void): (() => void) => {
    let timer = 0,
      frame = win.requestAnimationFrame(() => {
        frame = win.requestAnimationFrame(() => {
          timer = win.setTimeout(done);
        });
      });
    return () => {
      win.cancelAnimationFrame(frame);
      win.clearTimeout(timer);
    };
  };
  /** Closes what `generation` has open and releases it, whichever step fails. */
  const release = (generation: Generation) => {
    const failures: unknown[] = [];
    for (const step of [() => generation.env.leave(), () => retire(generation)])
      try {
        step();
      } catch (error) {
        failures.push(error);
      }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Could not release the timeline before its new data");
  };
  /** Takes the core before new data out of sight, and releases it. */
  const uncover = () => {
    const was = before;
    if (!was) return;
    before = null;
    was.cancel();
    try {
      release(was.old);
    } finally {
      for (const cover of was.covers) cover.owner.remove();
    }
  };
  /** Tells the core in sight where the mouse rests: what shows under it,
   * such as a tip, shows again. */
  const pointAgain = () => {
    if (pointer && alive) now?.core?.rest(...pointer);
  };
  /** Takes the core before new data away, if one is in sight. */
  const takeAway = () => {
    try {
      uncover();
    } catch (error) {
      // The new data shows: a cleanup that failed is the browser's to report.
      win.reportError(error);
    }
  };
  /** Shows the new core: the one before goes, and what is under the mouse shows. */
  const handOver = () => {
    takeAway();
    pointAgain();
  };
  // A hidden page draws no frames: the core before new data goes as it hides.
  const hidden = () => {
    if (doc.hidden) takeAway();
  };
  doc.addEventListener("visibilitychange", hidden);

  /** Takes the surface `name` out, if `only` is the one that shows it: what
   * the core showed over its surfaces closes, as it does on a page left. */
  const takeOut = (name: TimelineSurface, only?: Mount) => {
    const mount = mounted.get(name);
    if (!mount || (only && mount !== only)) return;
    // The core before new data goes with what it covered; the mouse leaves
    // the surface without saying so.
    takeAway();
    pointer = null;
    mounted.delete(name);
    const failures: unknown[] = [];
    for (const step of [() => now?.env.leave(), () => now?.regions.unplace(mount), () => mount.release()])
      try {
        step();
      } catch (error) {
        failures.push(error);
      }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Could not take the timeline's surface out");
  };

  const destroy = () => {
    if (!alive) return;
    takeAway();
    doc.removeEventListener("visibilitychange", hidden);
    alive = false;
    const last = now;
    now = null;
    notify = notifyView = notifyTime = notifyBusy = undefined;
    try {
      if (last) retire(last);
    } finally {
      for (const mount of mounted.values()) mount.release();
      mounted.clear();
    }
  };

  try {
    for (const [name, container] of initial) mounted.set(name, open(name, container));
    now = start(first, [...mounted.values()], prefs);
    ref = (known = now.core!.getView()).ref;
    busy = now.core!.busy();
    tellBusy();
  } catch (error) {
    for (const mount of mounted.values()) mount.release();
    mounted.clear();
    doc.removeEventListener("visibilitychange", hidden);
    alive = false;
    throw error;
  }

  return {
    mount(name, container) {
      const { regions, core } = live();
      allowed(name, mounted.keys());
      emptyHost(container);
      if (container.ownerDocument !== doc) throw new Error("A timeline's surfaces share one document");
      const mount = open(name, container);
      mounted.set(name, mount);
      try {
        regions.place(mount);
        core.refreshTheme();
      } catch (error) {
        mounted.delete(name);
        try {
          regions.unplace(mount);
        } finally {
          mount.release();
        }
        throw error;
      }
      return () => takeOut(name, mount);
    },
    unmount: (name) => takeOut(name),
    select: (target) => apply(() => live().core.select(target)),
    getView: () => live().core.getView(),
    setView: (view) => apply(() => live().core.setView(view)),
    setTime(next) {
      live().core.setTime(next);
      time = next;
    },
    setTheme(next) {
      const { core } = live();
      validTheme(next);
      core.setTheme(next);
    },
    replaceData(data) {
      const old = live();
      const next = validData(data);
      const onto = [...mounted.values()];
      // What the person sees stays in sight, over the new core, until that
      // has drawn: nothing blinks or jumps. Not what they opened, which new
      // data closes: it closes now. A core that came while one waited was
      // never in sight: the one before it still is. A hidden page draws
      // nothing, and shows nothing until it does.
      const waited = before !== null,
        covered = waited || (!old.core.busy() && !doc.hidden);
      if (!covered) old.env.leave();
      // What the person set up goes over to the new core, as a reload would
      // not: the filters, the search, the scroll, the focus.
      const view = old.core.getView(),
        carried = old.core.carry(),
        holder = onto.find((mount) => mount.root.activeElement),
        focused = holder?.root.activeElement as HTMLElement | null | undefined;
      const covers = covered && !waited ? onto.map(coverOf) : [];
      // The new core keeps its preferences apart until it has started: one
      // that fails leaves the instance's as they were.
      const trial: Prefs = { storage: memory(prefs.storage), session: memory(prefs.session) };
      try {
        for (const mount of onto) old.regions.unplace(mount);
      } catch (error) {
        for (const cover of covers) cover.owner.remove();
        throw error;
      }
      const scrolls = old.regions.scrolls();
      let fresh: Generation;
      try {
        fresh = start(next, onto, trial);
      } catch (error) {
        for (const cover of covers) cover.owner.remove();
        for (const mount of onto) old.regions.place(mount);
        focused?.focus({ preventScroll: true });
        try {
          old.core.refreshTheme();
        } catch (redraw) {
          throw new AggregateError([error, redraw], "The timeline could not start on new data, nor redraw its own", {
            cause: error,
          });
        }
        throw error;
      }
      prefs = trial;
      now = fresh;
      const core = fresh.core!;
      apply(() => {
        try {
          core.setView(view);
        } catch {
          // A range this data cannot show keeps the one it opens with.
        }
        try {
          core.resume(carried);
        } catch {
          // What this data cannot show stays as it opens.
        }
      });
      for (const [id, top, left] of scrolls) {
        const element = fresh.env.byId(id);
        if (!element) continue;
        element.scrollTop = top;
        element.scrollLeft = left;
      }
      if (holder) {
        const again = focused?.id ? fresh.env.byId(focused.id) : null;
        (again && holder.root.contains(again) ? again : holder.body).focus({ preventScroll: true });
      }
      const shown = core.getView();
      ref = shown.ref;
      known = shown;
      // What the new core opens on, as the film its data asks for.
      busy = core.busy();
      tellBusy();
      if (covered && !waited) {
        // What it showed goes on showing, playing where it played, over the
        // new core. Covers it cannot fill go at once, and it with them.
        const waiting = (before = { old, covers, cancel: () => {} });
        try {
          for (const cover of covers) old.regions.place(cover);
          waiting.cancel = afterDrawn(handOver);
        } catch (error) {
          takeAway();
          win.reportError(error);
        }
      } else {
        if (waited) {
          // The core in sight waits for the newest to draw.
          before!.cancel();
          before!.cancel = afterDrawn(handOver);
        }
        try {
          release(old);
        } catch (error) {
          // The new data shows: a cleanup that failed is the browser's to report.
          win.reportError(error);
        }
      }
      return shown;
    },
    destroy,
  };
}
