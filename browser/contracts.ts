/** Times are seconds since 1970, as in CAT's data contract. */
export interface TimelineView {
  from: number;
  to: number;
  ref: string | null;
}
export type TimelineTheme = "system" | "light" | "dark";
/** @internal Where a page keeps the theme a person chose. */
export const THEME_KEY = "usage-timeline.theme";
/** A region of the timeline a host can place on its own: `page` is all of
 * them, in CAT's layout; the others are its header, counts, legend, range
 * strip, timeline and panel. */
export type TimelineSurface = "page" | "header" | "counts" | "legend" | "strip" | "timeline" | "panel";
export interface TimelineOptions {
  data: unknown;
  theme?: TimelineTheme;
  onSelect?: (selection: { ref: string } | null) => void;
  /** Empty elements to show surfaces in from the start; a surface given no
   * element is left out. */
  surfaces?: Partial<Record<TimelineSurface, HTMLElement | null | undefined>>;
}
export interface Timeline {
  /** Shows `surface` in an empty element; the function answered takes it out. */
  mount(surface: TimelineSurface, container: HTMLElement): () => void;
  select(ref: string): boolean;
  getView(): TimelineView;
  setView(view: TimelineView): void;
  setTheme(theme: TimelineTheme): void;
  /** Shows `data` in place of the timeline's, keeping what the person set
   * up; answers the view it shows, its selection null where `data` lacks it. */
  replaceData(data: unknown): TimelineView;
  /** Takes `surface` out of the element it shows in, if it shows. */
  unmount(surface: TimelineSurface): void;
  destroy(): void;
}
/** @internal The bundle factory's private contract. */
export interface Core {
  select(ref: string): boolean;
  getView(): TimelineView;
  setView(view: TimelineView): void;
  refreshTheme(): void;
  setTheme(theme: TimelineTheme): void;
  carry(): Carried;
  resume(carried: Carried): void;
}
/** @internal What a core hands the one replacing it. */
export type Carried = { readonly view: object; readonly q: string };
