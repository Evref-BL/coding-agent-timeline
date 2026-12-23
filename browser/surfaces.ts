import type { RootSet, ViewRoot } from "./environment.ts";
import type { TimelineSurface } from "./contracts.ts";

/** The regions of the page, by the surface that shows each. `page` is all
 * of them, in the standalone page's layout. */
export const SURFACES: readonly TimelineSurface[] = [
  "page",
  "header",
  "counts",
  "legend",
  "strip",
  "timeline",
  "panel",
];
const REGIONS: Record<Exclude<TimelineSurface, "page">, readonly string[]> = {
  header: ["header.top"],
  counts: ["#stats"],
  legend: ["#legend"],
  strip: [".overview"],
  // The tooltip shows over the timeline's canvases only.
  timeline: [".tl-box", "#tip"],
  panel: ["#panelBox"],
};

/** A surface's place in a host: an element of the instance in the host's
 * container, its shadow root and the root's `.cat-root`. */
export interface Mount extends ViewRoot {
  name: TimelineSurface;
  owner: HTMLElement;
  root: ShadowRoot;
}

/** An element of the instance's own, with a shadow root styled by `sheet`:
 * closed for what only shows, which the page's queries do not reach. */
export function shadow(
  doc: Document,
  sheet: CSSStyleSheet,
  name: TimelineSurface | "home",
  mode: ShadowRootMode = "open",
): Mount {
  const owner = doc.createElement("cat-viewer");
  owner.setAttribute("surface", name);
  const root = owner.attachShadow({ mode });
  root.adoptedStyleSheets = [sheet];
  const body = doc.createElement("div");
  body.className = `cat-root cat-surface-${name}`;
  // A canvas is not focusable: its surface takes the focus for the keys.
  body.tabIndex = -1;
  root.append(body);
  return { name: name as TimelineSurface, owner, root, body, theme: body };
}

const BASE = /^cat-(root|surface-.+)$/;
type Watcher = (root: ViewRoot) => () => void;

/** One core's markup and where its regions are: in the surfaces it is
 * placed in, the rest in a detached home. */
export class Regions implements RootSet {
  readonly standalone = false;
  readonly home: Mount;
  private readonly regions = new Map<TimelineSurface, Node[]>();
  private readonly marks = new Map<Node, Comment>();
  private readonly placed: Mount[] = [];
  private readonly watchers = new Set<Watcher>();
  private readonly attached = new Map<Mount, Map<Watcher, () => void>>();
  // Where the elements of a surface taken out were scrolled to: a node out
  // of the document loses it.
  private readonly scrolled = new Map<Element, [top: number, left: number]>();

  constructor(doc: Document, sheet: CSSStyleSheet, nodes: readonly Node[]) {
    this.home = shadow(doc, sheet, "home");
    this.home.body.append(...nodes);
    this.regions.set("page", [...this.home.body.childNodes]);
    for (const [name, selectors] of Object.entries(REGIONS))
      this.regions.set(
        name as TimelineSurface,
        selectors.map((selector) => {
          const got = this.home.body.querySelector(selector);
          if (!got) throw new Error(`The timeline's shell has no ${selector}`);
          return got;
        }),
      );
  }

  all(): readonly ViewRoot[] {
    return [...this.placed, this.home];
  }

  watch(attach: Watcher): () => void {
    this.watchers.add(attach);
    for (const mount of this.placed) this.attached.get(mount)!.set(attach, attach(mount));
    return () => {
      this.watchers.delete(attach);
      const failures: unknown[] = [];
      for (const each of this.attached.values()) {
        const detach = each.get(attach);
        each.delete(attach);
        try {
          detach?.();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, "Could not detach the timeline from its surfaces");
    };
  }

  near(node?: Node | null): ViewRoot {
    const at = node?.getRootNode();
    return (
      this.placed.find((mount) => mount.root === at) ??
      this.placed.find((mount) => mount.root.activeElement) ??
      this.placed.find((mount) => mount.owner.isConnected) ??
      this.home
    );
  }

  adopt(overlay: HTMLElement, anchor?: Node | null): void {
    const to = this.near(anchor ?? overlay);
    if (overlay.getRootNode() !== to.root) this.move(overlay, to.body);
  }

  /** Puts `mount`'s region in it, with the page's body classes, and the
   * listeners on the page's roots. */
  place(mount: Mount): void {
    for (const node of this.regions.get(mount.name)!) this.move(node, mount.body);
    for (const name of this.home.body.classList) if (!BASE.test(name)) mount.body.classList.add(name);
    if (this.home.body.dataset.theme) mount.body.dataset.theme = this.home.body.dataset.theme;
    else delete mount.body.dataset.theme;
    this.placed.push(mount);
    const each = new Map<Watcher, () => void>();
    this.attached.set(mount, each);
    for (const attach of this.watchers) each.set(attach, attach(mount));
    for (const [element, [top, left]] of this.scrolled)
      if (mount.body.contains(element)) {
        element.scrollTop = top;
        element.scrollLeft = left;
        this.scrolled.delete(element);
      }
  }

  /** Takes back what `mount` holds of this markup, overlays it adopted too. */
  unplace(mount: Mount): void {
    const at = this.placed.indexOf(mount);
    if (at < 0) return;
    this.placed.splice(at, 1);
    const failures: unknown[] = [];
    for (const detach of this.attached.get(mount)!.values())
      try {
        detach();
      } catch (error) {
        failures.push(error);
      }
    this.attached.delete(mount);
    for (const element of mount.body.querySelectorAll("*"))
      if (element.scrollTop || element.scrollLeft) this.scrolled.set(element, [element.scrollTop, element.scrollLeft]);
    for (const node of Array.from(mount.body.childNodes)) {
      const mark = this.marks.get(node);
      if (mark) mark.before(node);
      else node.remove();
    }
    for (const name of Array.from(mount.body.classList)) if (!BASE.test(name)) mount.body.classList.remove(name);
    if (failures.length) throw new AggregateError(failures, "Could not detach the timeline from a surface");
  }

  /** Where the elements with an id of the surfaces taken out were scrolled
   * to, by id: for the markup that replaces this. */
  scrolls(): [id: string, top: number, left: number][] {
    return [...this.scrolled]
      .filter(([element]) => element.id)
      .map(([element, [top, left]]) => [element.id, top, left]);
  }

  /** The surfaces placed now, as a copy that placing and unplacing leave alone. */
  get surfaces(): readonly Mount[] {
    return [...this.placed];
  }

  /** Moves `node` into `body`, leaving a mark where it was in the home. */
  private move(node: Node, body: HTMLElement): void {
    if (!this.marks.has(node)) {
      const mark = body.ownerDocument.createComment("");
      this.marks.set(node, mark);
      node.parentNode?.insertBefore(mark, node);
    }
    body.append(node);
  }
}
