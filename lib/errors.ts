/** A stop whose message says what to do about it, shown without a trace. */
export class BuildError extends Error {}

/** A page asked of sessions none of which holds a prompt or a call. */
export class NoSessionError extends BuildError {}

/** A mistake in a command's arguments: `arg` names the argument, and `says`
 * what it takes, after its name. Without `arg`, `says` stands alone. Each
 * side words it in its own spelling: --since on the command line, since in
 * a tool call. */
export class ArgumentError extends BuildError {
  readonly says: string;
  readonly arg: string | undefined;
  readonly other: string | undefined;
  constructor(says: string, arg?: string, other?: string) {
    super(arg ? `${arg}${other ? ` and ${other}` : ""} ${says}` : says);
    this.says = says;
    this.arg = arg;
    this.other = other;
  }
  /** Its message, the arguments named as `spell` spells them. */
  worded(spell: (arg: string) => string): string {
    if (!this.arg) return this.says;
    return this.other ? `${spell(this.arg)} and ${spell(this.other)} ${this.says}` : `${spell(this.arg)} ${this.says}`;
  }
}

/** One word of `words`, as given in any case, or `fallback` where none is
 * given. An ArgumentError names `arg` for a word that is none of them. */
export function oneOf<T extends string>(words: readonly T[], given: string | undefined, arg: string, fallback: T): T {
  if (given === undefined) return fallback;
  const v = given.trim().toLowerCase(),
    hit = words.find((w) => w.toLowerCase() === v);
  if (!hit) throw new ArgumentError(`takes ${words.join(", ")}, not ${JSON.stringify(given)}`, arg);
  return hit;
}

/** The words of `words` given, each value in any case and holding several
 * with commas between them, in the order given; `alias` gives some of them
 * another name. An ArgumentError names `arg` for a word that is none of
 * them, or for more than `max` words. */
export function listArg<T extends string>(
  words: readonly T[],
  given: readonly string[] | undefined,
  arg: string,
  { alias = {}, max }: { alias?: Readonly<Record<string, T>>; max?: number } = {},
): T[] {
  const list = (given ?? [])
    .flatMap((g) => g.split(","))
    .map((g) => g.trim().toLowerCase())
    .filter(Boolean)
    .map((g) => (Object.hasOwn(alias, g) ? alias[g] : g));
  for (const w of list)
    if (!(words as readonly string[]).includes(w))
      throw new ArgumentError(`takes ${words.join(", ")}, not ${JSON.stringify(w)}`, arg);
  if (max !== undefined && list.length > max)
    throw new ArgumentError(`takes ${max === 2 ? "one or two" : `at most ${max}`} of them`, arg);
  return list as T[];
}
