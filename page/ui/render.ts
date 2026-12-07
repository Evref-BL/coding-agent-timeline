import { render as preactRender } from "preact";
import { env } from "../environment.ts";

const roots = new Set<Parameters<typeof preactRender>[1]>();
env.onDispose(() => {
  for (const root of roots) preactRender(null, root);
  roots.clear();
});
export function render(...args: Parameters<typeof preactRender>) {
  roots.add(args[1]);
  return preactRender(...args);
}
