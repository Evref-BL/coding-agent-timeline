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
  /** Takes the view once the person has changed the range, as a drag or a
   * zoom rests. */
  onView?: (view: TimelineView) => void;
  /** Takes the time the person presses, or drags to, on the time axis, in
   * seconds since 1970. The line moves as the host gives it to `setTime`. */
  onTime?: (time: number) => void;
  /** Takes whether the person has something open that new data would close:
   * a popover, a dialog, Align or the film. A host that replaces the data
   * waits for false. The replay stays open with new data. */
  onBusy?: (busy: boolean) => void;
  /** Whether the data grows with the present, as the live page's does: while
   * the range ends after the data was built, the replay follows the present. */
  live?: boolean;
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
  /** Shows a line at `time`, in seconds since 1970, down the lanes and on the
   * range strip; null takes it away. */
  setTime(time: number | null): void;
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
  setTime(time: number | null): void;
  refreshTheme(): void;
  setTheme(theme: TimelineTheme): void;
  carry(): Carried;
  busy(): boolean;
  resume(carried: Carried): void;
  /** Shows the mouse resting at (x, y), in the page's pixels, as a move there would. */
  rest(x: number, y: number): void;
}
/** @internal What a core hands the one replacing it. */
export type Carried = { readonly view: object; readonly q: string; readonly replay?: object | null };
