import type { Environment } from "../browser/environment.ts";

// Bound lexically by the static bundle factory, never installed on window.
declare const catEnvironment: Environment;
export const env = catEnvironment;

/** Keeps `value` in the page's storage under `key`, as JSON, where the
 * storage takes it: a storage that refuses keeps nothing. */
export function keep(key: string, value: unknown) {
  try {
    env.storage.setItem(key, JSON.stringify(value));
  } catch {}
}
/** What the page's storage keeps under `key`, read as JSON: null where it
 * keeps nothing, or nothing that reads. */
export function kept(key: string): any {
  try {
    return JSON.parse(env.storage.getItem(key) || "null");
  } catch {
    return null;
  }
}
