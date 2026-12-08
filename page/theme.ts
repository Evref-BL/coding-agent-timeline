import { env } from "./environment.ts";
import { THEME_KEY, type TimelineTheme } from "../browser/contracts.ts";
// The page's theme: the system's appearance, or light or dark whatever the
// system's is. The header's button steps through them, and the page
// remembers the choice; an embedding's host sets it too.

const NEXT: Record<TimelineTheme, TimelineTheme> = { system: "light", light: "dark", dark: "system" };
const darkSystem = env.window.matchMedia("(prefers-color-scheme: dark)");

let theme: TimelineTheme = "system";
try {
  const kept = env.storage.getItem(THEME_KEY);
  if (kept === "light" || kept === "dark") theme = kept;
} catch {}

/** The theme chosen, and the one the system's choice gives. */
export const chosenTheme = () => theme;
export const shownTheme = (): "light" | "dark" =>
  theme === "system" ? (darkSystem.matches ? "dark" : "light") : theme;

/** Sets the roots' theme to the one chosen. */
export function applyTheme() {
  env.rootTheme(theme === "system" ? null : theme);
}

/** Chooses `next`, keeps it, and sets the roots' theme. */
export function chooseTheme(next: TimelineTheme) {
  theme = next;
  try {
    if (next === "system") env.storage.removeItem(THEME_KEY);
    else env.storage.setItem(THEME_KEY, next);
  } catch {}
  applyTheme();
}
/** The theme the header's button chooses next. */
export const nextTheme = () => NEXT[theme];

/** Runs `repaint` when the system's appearance changes. */
export const onSystemTheme = (repaint: () => void) => env.listen(darkSystem, "change", repaint);

applyTheme();
