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
