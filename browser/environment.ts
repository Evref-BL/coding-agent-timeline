import type { PageData } from "../lib/data.ts";

type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem"> & { keys(): string[] };
export type { StoragePort };

/** A root holding part of a timeline: the standalone document, or one of an
 * embedded instance's shadow roots. `body` is its `.cat-root`. */
export interface ViewRoot {
  root: Document | ShadowRoot;
  body: HTMLElement;
  /** Where the theme's custom properties are read. */
  theme: HTMLElement;
}

/** The roots of one core: where its regions are, and where an overlay goes. */
export interface RootSet {
  /** Each root holding part of the core, the detached home among them. */
  all(): readonly ViewRoot[];
  /** Calls `attach` for each connected root, now and as one is mounted; the
   * function it answers detaches it, at unmount or as `watch` is undone. */
  watch(attach: (root: ViewRoot) => () => void): () => void;
  /** The connected root holding `node`, else the one holding the focus, else
   * the first connected one, else the home. */
  near(node?: Node | null): ViewRoot;
  /** Moves `overlay` into the root `near(anchor)` answers. */
  adopt(overlay: HTMLElement, anchor?: Node | null): void;
  /** Whether a root is in the standalone page, whose roots are the window's. */
  standalone: boolean;
}

export interface Placement {
  x: number;
  y: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Environment {
  data: PageData | null;
  document: Document;
  window: Window & typeof globalThis;
  standalone: boolean;
  storage: StoragePort;
  session: StoragePort;
  selectionChanged(): void;
  /** Runs as the range in view rests, a moment after each draw. */
  viewSettled(): void;
  /** Takes the time a person asks for on the time axis, in seconds since
   * 1970; null where the host takes none. */
  timeAsked: ((at: number) => void) | null;
  /** Takes whether the person has something open that new data would close. */
  busyChanged(busy: boolean): void;
  exportPage: (data: PageData) => Promise<string>;
  preview?: (container: HTMLElement, data: PageData) => () => void;
  /** The service the page may share by a link with; none in an embed, whose
   * host says what it reaches. */
  share: string | null;
  /** Whether its data grows with the present, as the live page's does. */
  live: boolean;
  /** An element of the page by its id, wherever its region is. */
  byId(id: string): HTMLElement | null;
  query<E extends Element = HTMLElement>(selector: string): E | null;
  queryAll<E extends Element = HTMLElement>(selector: string): E[];
  /** The element of the page that has the focus, or null. */
  active(): Element | null;
  /** Whether a modal dialog of the page is open. */
  modal(): boolean;
  /** Sets a class on the page's body, in each of its roots. */
  rootClass(name: string, on: boolean): void;
  /** Sets the theme of each of the page's roots: light, dark, or null for
   * the system's. */
  rootTheme(theme: string | null): void;
  /** The element whose computed style holds the theme. */
  styleRoot(): HTMLElement;
  /** A connected element to put a passing element in, near `anchor`. */
  layer(anchor?: Node | null): HTMLElement;
  /** Moves an overlay into the root of `anchor`, before it shows there. */
  adopt(overlay: HTMLElement, anchor?: Node | null): void;
  /** Client coordinates as the position of an absolute overlay `inside` a
   * root, with that root's visible bounds. */
  point(x: number, y: number, inside: Element): Placement;
  listen<K extends keyof HTMLElementEventMap>(
    target: EventTarget,
    type: K,
    handler: (event: HTMLElementEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  /** Listens on each root of the page, including those mounted later. */
  listenRoot<K extends keyof DocumentEventMap>(
    type: K,
    handler: (event: DocumentEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  listenGlobal<K extends keyof WindowEventMap>(
    type: K,
    handler: (event: WindowEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  setTimeout(callback: () => void, delay?: number): number;
  clearTimeout(id: number | undefined): void;
  requestAnimationFrame: typeof requestAnimationFrame;
  ResizeObserver: typeof ResizeObserver;
  /** Registers what the core puts away as one of its surfaces is taken
   * out, or its data replaced: a dialog, popover or tooltip open over it,
   * and a write it had yet to make. */
  onLeave(callback: () => void): void;
  /** Puts away what `onLeave` registered. */
  leave(): void;
  onDispose(callback: () => void): void;
  destroy(): void;
}

/** Storage in memory: empty, or a copy of `from`. */
export const memory = (from?: StoragePort): StoragePort => {
  const entries = new Map<string, string>();
  for (const key of from?.keys() ?? []) {
    const value = from!.getItem(key);
    if (value !== null) entries.set(key, value);
  }
  return {
    keys: () => [...entries.keys()],
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value);
    },
    removeItem: (key) => {
      entries.delete(key);
    },
  };
};

/** The standalone page's one root: the document. */
export function documentRoots(doc: Document): RootSet {
  const only: ViewRoot = { root: doc, body: doc.body, theme: doc.documentElement };
  return {
    all: () => [only],
    watch(attach) {
      return attach(only);
    },
    near: () => only,
    adopt() {},
    standalone: true,
  };
}

export interface EnvironmentOptions {
  data: PageData;
  roots: RootSet;
  /** The instance's preferences, which outlive a core it replaces. */
  storage?: StoragePort;
  session?: StoragePort;
  exportPage: (data: PageData) => Promise<string>;
  preview?: (container: HTMLElement, data: PageData) => () => void;
  share?: string | null;
  live?: boolean;
}

/** Each core owns its effects; even a partially initialized one can be disposed. */
export function environment(options: EnvironmentOptions): Environment {
  const { roots } = options;
  const doc = roots.near().body.ownerDocument;
  const owner = doc.defaultView;
  if (!owner) throw new Error("The timeline needs a document with a window");
  const win = owner;
  const standalone = roots.standalone;
  const cleanups: (() => void)[] = [],
    disposers: (() => void)[] = [],
    leavers: (() => void)[] = [],
    timers = new Set<number>(),
    frames = new Set<number>();
  let alive = true;
  const stored = (which: "localStorage" | "sessionStorage"): StoragePort => ({
    keys: () => Object.keys(win[which]),
    getItem: (key) => win[which].getItem(key),
    setItem: (key, value) => win[which].setItem(key, value),
    removeItem: (key) => win[which].removeItem(key),
  });
  const listen = (
    target: EventTarget,
    type: string,
    handler: EventListener,
    settings?: boolean | AddEventListenerOptions,
  ) => {
    target.addEventListener(type, handler, settings);
    cleanups.push(() => target.removeEventListener(type, handler, settings));
  };
  const listenRoots = (type: string, handler: EventListener, settings?: boolean | AddEventListenerOptions) => {
    cleanups.push(
      roots.watch(({ root }) => {
        root.addEventListener(type, handler, settings);
        return () => root.removeEventListener(type, handler, settings);
      }),
    );
  };
  const find = <E extends Element>(selector: string): E | null => {
    for (const { root } of roots.all()) {
      const got = root.querySelector<E>(selector);
      if (got) return got;
    }
    return null;
  };
  const env: Environment = {
    data: options.data,
    document: doc,
    window: win,
    standalone,
    storage: options.storage ?? (standalone ? stored("localStorage") : memory()),
    session: options.session ?? (standalone ? stored("sessionStorage") : memory()),
    selectionChanged: () => {},
    viewSettled: () => {},
    timeAsked: null,
    busyChanged: () => {},
    exportPage: options.exportPage,
    preview: options.preview,
    share: options.share ?? null,
    live: options.live ?? false,
    byId(id) {
      for (const { root } of roots.all()) {
        const got = root.getElementById(id);
        if (got) return got;
      }
      return null;
    },
    query: find,
    queryAll<E extends Element>(selector: string) {
      return roots.all().flatMap(({ root }) => Array.from(root.querySelectorAll<E>(selector)));
    },
    active() {
      if (standalone) return doc.activeElement;
      for (const { root } of roots.all()) if (root.activeElement) return root.activeElement;
      return null;
    },
    modal: () => find("dialog:modal") !== null,
    rootClass(name, on) {
      for (const { body } of roots.all()) body.classList.toggle(name, on);
    },
    rootTheme(theme) {
      for (const { theme: element } of roots.all())
        if (theme) element.dataset.theme = theme;
        else delete element.dataset.theme;
    },
    styleRoot: () => roots.near().theme,
    layer: (anchor) => roots.near(anchor).body,
    adopt: (overlay, anchor) => roots.adopt(overlay, anchor),
    point(x, y, inside) {
      if (standalone) return { x, y, left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight };
      const body = roots.near(inside).body,
        rect = body.getBoundingClientRect(),
        left = body.scrollLeft,
        top = body.scrollTop;
      return {
        x: left + (x - rect.left) / (rect.width / body.offsetWidth || 1),
        y: top + (y - rect.top) / (rect.height / body.offsetHeight || 1),
        left,
        top,
        right: left + body.clientWidth,
        bottom: top + body.clientHeight,
      };
    },
    listen(target, type, handler, settings) {
      listen(target, type, handler as EventListener, settings);
    },
    listenRoot(type, handler, settings) {
      listenRoots(type, handler as EventListener, settings);
    },
    listenGlobal(type, handler, settings) {
      if (!standalone && (type === "hashchange" || type === "popstate")) return;
      if (!standalone && (type === "keydown" || type === "keyup"))
        listenRoots(type, handler as EventListener, settings);
      else listen(win, type, handler as EventListener, settings);
    },
    setTimeout(callback, delay) {
      const id = win.setTimeout(() => {
        timers.delete(id);
        if (alive) callback();
      }, delay);
      timers.add(id);
      return id;
    },
    clearTimeout(id) {
      win.clearTimeout(id);
      if (id !== undefined) timers.delete(id);
    },
    requestAnimationFrame(callback) {
      const id = win.requestAnimationFrame((time) => {
        frames.delete(id);
        if (alive) callback(time);
      });
      frames.add(id);
      return id;
    },
    ResizeObserver: class implements ResizeObserver {
      private readonly observer: ResizeObserver;
      // Kept until it is disconnected: one that a surface makes each time it opens is let go.
      private readonly cleanup = () => this.observer.disconnect();
      constructor(callback: ResizeObserverCallback) {
        this.observer = new win.ResizeObserver((entries) => {
          if (alive) callback(entries, this);
        });
        cleanups.push(this.cleanup);
      }
      observe(target: Element, settings?: ResizeObserverOptions) {
        this.observer.observe(target, settings);
      }
      unobserve(target: Element) {
        this.observer.unobserve(target);
      }
      disconnect() {
        this.observer.disconnect();
        const at = cleanups.indexOf(this.cleanup);
        if (at !== -1) cleanups.splice(at, 1);
      }
    },
    onLeave(callback) {
      leavers.push(callback);
    },
    leave() {
      if (!alive) return;
      const failures: unknown[] = [];
      for (const put of leavers)
        try {
          put();
        } catch (error) {
          failures.push(error);
        }
      if (failures.length) throw new AggregateError(failures, "Could not put the timeline's overlays away");
    },
    onDispose(callback) {
      disposers.push(callback);
    },
    destroy() {
      if (!alive) return;
      alive = false;
      leavers.length = 0;
      // Unmount surfaces before removing the listeners and observers they use.
      const failures: unknown[] = [];
      for (const cleanup of [...disposers.splice(0).reverse(), ...cleanups.splice(0).reverse()]) {
        try {
          cleanup();
        } catch (error) {
          failures.push(error);
        }
      }
      for (const id of timers) win.clearTimeout(id);
      for (const id of frames) win.cancelAnimationFrame(id);
      timers.clear();
      frames.clear();
      env.selectionChanged = env.viewSettled = () => {};
      env.busyChanged = () => {};
      env.timeAsked = null;
      env.data = null;
      env.storage = memory();
      env.session = memory();
      if (failures.length) throw new AggregateError(failures, "Could not release all timeline resources");
    },
  };
  return env;
}
