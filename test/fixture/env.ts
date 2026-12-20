// The environment the tests run in: variables set for the tests of a file
// or of a describe, or while one function runs, and put back after.
import path from "node:path";
import { after, before } from "node:test";

/** Environment variables to set, an undefined one to unset. */
export type Env = Record<string, string | undefined>;

const HOMES = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "HOME", "USERPROFILE", "XDG_CACHE_HOME"];

/** The variables of the fixture's environment that say where the hosts and
 * the cache keep their files, and the home folder. */
export const homes = (env: Record<string, string>): Env => Object.fromEntries(HOMES.map((k) => [k, env[k]]));

/** A machine whose home folder is `home`, with each host's folder in it. */
export const homeIn = (home: string): Env => ({
  HOME: home,
  USERPROFILE: home,
  CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
  CODEX_HOME: path.join(home, ".codex"),
  COPILOT_HOME: path.join(home, ".copilot"),
});

/** PATH with the fixture's own commands first: its gh, glab and open. */
export const fixturePath = (): string =>
  [path.join(import.meta.dirname, "bin"), process.env.PATH].filter(Boolean).join(path.delimiter);

/** Sets `vars` and answers what puts back what they were. */
export function setEnv(vars: Env): () => void {
  const was: Env = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  assign(vars);
  return () => assign(was);
}

function assign(vars: Env): void {
  for (const [k, v] of Object.entries(vars))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
}

/** Sets what `vars` answers before the tests of the file or describe it is
 * called in, once the hooks registered before it have run, and puts it back
 * after them. */
export function useEnv(vars: () => Env): void {
  let undo = () => {};
  before(() => {
    undo = setEnv(vars());
  });
  after(() => undo());
}

/** What `f` answers with `vars` set, put back once it is done, whether it
 * throws or not, and once its promise settles where it answers one. */
export function withEnv<T>(vars: Env, f: () => T): T {
  const undo = setEnv(vars);
  let answer: T;
  try {
    answer = f();
  } catch (e) {
    undo();
    throw e;
  }
  if (answer instanceof Promise) return answer.finally(undo) as T;
  undo();
  return answer;
}
