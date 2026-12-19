// SQLite, as Node has it: for the store, and for a host that keeps what its
// sessions are in a database.

/** SQLite as this Node has it, or null. Node 22 warns on each run that it
 * is new, on the error output of every command; that warning is left out. */
export function sqlite(): typeof import("node:sqlite") | null {
  const was = Object.getOwnPropertyDescriptor(process, "emitWarning")!;
  process.emitWarning = () => {};
  try {
    return process.getBuiltinModule?.("node:sqlite") ?? null;
  } catch {
    return null;
  } finally {
    Object.defineProperty(process, "emitWarning", was);
  }
}
