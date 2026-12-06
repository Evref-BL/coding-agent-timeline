// What the build and its plugins say on stderr as they go, and the work that
// says nothing: a page an agent asks for answers what it holds instead.
import { AsyncLocalStorage } from "node:async_hooks";

const silent = new AsyncLocalStorage<true>();

/** Says `s` on stderr, a line, unless the work running is quiet. */
export function log(s: string): void {
  if (!silent.getStore()) process.stderr.write(s + "\n");
}

/** Runs `work`, and what it starts, saying nothing through log. */
export const quietly = <T>(work: () => T): T => silent.run(true, work);
