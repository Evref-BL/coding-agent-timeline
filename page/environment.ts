import type { Environment } from "../browser/environment.ts";

// Bound lexically by the static bundle factory, never installed on window.
declare const catEnvironment: Environment;
export const env = catEnvironment;
