// Why a call failed: its message on one line, the class read from it, and
// the pattern that groups the calls that gave the same error.
import { BuildError } from "./errors.ts";
import { Pattern, cut, dumps, isDict, or, splitLines, strip } from "./text.ts";
import type { Plugin } from "./types.ts";

// The first five follow pharo-agent-analytics's error kinds where a call's
// text says which; the rest are what only the host sees.
export const FAIL_CLASSES = [
  "exception",
  "compilation",
  "input schema",
  "domain",
  "timeout",
  "unreachable",
  "refused by the host",
  "declined",
  "exit code",
  "other",
];

const FAIL_BASE: [cls: string, pattern: string, flags: string][] = [
  [
    "declined",
    String.raw`user doesn't want to proceed|user (?:rejected|declined|denied)|denied by the user|` +
      String.raw`request interrupted by user|tool use was rejected|tool call interrupted|aborted by (?:the )?user`,
    "i",
  ],
  ["exit code", String.raw`^Exit code -?\d+`, ""],
  [
    "input schema",
    String.raw`InputValidationError|invalid (?:method )?param|invalid arguments?\b|input schema|` +
      String.raw`required (?:property|parameter|argument)|unexpected (?:property|argument)|` +
      String.raw`must be (?:a|an|one of|of type)|MCPInvalidToolInput|is not of type|` +
      String.raw`\b(?:is|are) required\b|also needs\b`,
    "i",
  ],
  [
    "refused by the host",
    String.raw`^<tool_use_error>|hook error|denied by (?:a |the )?(?:built-in )?Claude Code|` +
      String.raw`auto mode classifier|^Blocked:|has not been read yet|has been modified since|` +
      String.raw`not approved for tool access`,
    "i",
  ],
  [
    "compilation",
    // A count of what did not compile says less than the reason after it.
    String.raw`during compilation|unable to compile|compiled 0 of(?! \d+ \w+\. \d+ failed\. · )|` +
      String.raw`compiled \d+ of \d+ \w+\. [1-9]\d* failed\.(?! · )|syntax error|parse error|could not parse`,
    "i",
  ],
  ["timeout", String.raw`timed? ?out|timeout|deadline exceeded|its time limit`, "i"],
  [
    "unreachable",
    String.raw`ECONNREFUSED|connection refused|fetch failed|not connected|socket hang up|` +
      String.raw`could not connect|is not running|server .{0,40}(?:closed|crashed)|` +
      String.raw`ConnectionClosed|ECONNRESET|stopped before answering`,
    "i",
  ],
  [
    "exception",
    String.raw`during execution|failed \([A-Z]\w+\)|Internal JSON-RPC error|` +
      String.raw`Traceback \(most recent|Exception:|\bError: `,
    "i",
  ],
  [
    "domain",
    String.raw`^No |\bno (?:such|registered|MCP tool|matching|method|class|repository|package)\b|` +
      String.raw`not found|does not exist|doesn't exist|already exists|unknown|cannot|can't|` +
      String.raw`did not|nothing to|no changes|refus|not (?:a|an) |is not|matches no|` +
      String.raw`verification failed|not installed|^Failed |^Unable to |requires at least|already registered|` +
      String.raw`^There is no |^Got \d+ of \d+`,
    "i",
  ],
];

export const FAIL_MSG_MAX = 300;

// The kinds of a content's parts that hold text: Claude Code's, and Codex's
// input and output.
const TEXT_PARTS: ReadonlySet<unknown> = new Set(["text", "input_text", "output_text"]);

/** The text blocks of a message's content, or of an MCP tool's result. */
/** How much of an answer's first line is its opening. */
export const OPENING_LENGTH = 1000;

/** An answer's opening: its first line, cut at OPENING_LENGTH characters. A
 * plugin reads how its check ended from it, and the store keeps it. */
export const openingOf = (text: string) => text.trimStart().split("\n", 1)[0].slice(0, OPENING_LENGTH);

/** What a host answers for a command it left running in the background,
 * which has not ended: Claude Code's. */
export const BACKGROUND =
  /^Command (?:was moved to the background|running in background|did not complete within\b[^\n]*?\bmoved to the background)\b/;

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((x) => isDict(x) && TEXT_PARTS.has(x.type) && typeof x.text === "string")
      .map((x) => (x as { text: string }).text)
      .join("\n");
  }
  // An MCP tool's result, its content as the protocol gives it.
  if (isDict(content) && Array.isArray(content.content)) return textOf(content.content);
  return "";
}

// The lines Codex writes before a tool's output: its chunk, the time, the
// exit code, the tokens, or a script's outcome; then `Output:`.
const CODEX_HEAD = new Pattern(
  String.raw`^(?:(?:(?:Chunk ID|Wall time|Process exited with code|Process running with session ID|` +
    String.raw`Original token count|Script (?:failed|completed))\b|Exit code:)[^\n]*\n){1,6}Output:(?:\n|$)` +
    String.raw`(?:Total output lines: \d+\n)?`,
);
const CODEX_EXIT = new Pattern(String.raw`(?:Process exited with code|Exit code:?) (-?\d+)`);
const SCRIPT_ERROR = new Pattern(String.raw`^\s*Script error\n`);
const SCRIPT_FAILED = new Pattern(String.raw`^Script failed\n`);

/** A Codex tool's output without the lines Codex writes before it, and
 * the exit code they give, or null where they give none. */
function codexOutput(text: string): [output: string, exit: string | null] {
  const head = CODEX_HEAD.match(text);
  if (!head) return [SCRIPT_FAILED.sub("", text), null];
  const exit = CODEX_EXIT.search(head[0]);
  const output = text.slice(head[0].length);
  return [SCRIPT_ERROR.sub("", output), exit && exit[1] !== "0" ? exit[1] : null];
}

const TAG = new Pattern(String.raw`</?tool_use_error>`);
const JSON_FIELD = new Pattern(String.raw`"(?:summary|message|error)"\s*:\s*"((?:[^"\\]|\\.){1,400})"`);
const EXIT_CODE = new Pattern(String.raw`Exit code -?\d+`);
const USER_SAID = new Pattern(String.raw`(the user said:).*`, "is");
const SPACES = new Pattern(String.raw`\s+`);

// How a program begins the line that says its error. A line that only holds
// the word, as code that a command printed does, is not one: indented, or
// with more words before it.
const ERROR_LINE = new Pattern(
  [
    String.raw`^(?:fatal|error|ERROR|Error|panic|npm (?:error|ERR!))(?::| ) *\S`,
    // An exception: Python's last line, JavaScript's first.
    String.raw`^(?:[A-Za-z_][\w.]*)?(?:Error|Exception)(?: \[\w+\])?: \S`,
    // A command's own: ls: file: No such file or directory
    String.raw`^\S+(?: line \d+)?: (?:.*: )?(?:No such file or directory|command not found|Permission denied|` +
      String.raw`Operation not permitted|Is a directory|Not a directory|not found)$`,
    // The shell's
    String.raw`^(?:zsh|bash|sh|\(eval\)|/bin/\w+):(?:\d+:)? \S`,
    String.raw`^make(?:\[\d+\])?: \*\*\*`,
    // A test that failed, and a compiler's: file.ts(3,4): error …
    String.raw`^✖ (?!failing tests)\S`,
    String.raw`^\S+(?:\(\d+,\d+\)|:\d+:\d+)(?: -)?:? (?:error|Error)\b`,
  ].join("|"),
);
// The colours a program prints.
const COLOUR = new Pattern(String.raw`\x1b\[[0-9;]*m`);
// Of any script: the words of a pattern are ASCII.
const LETTER = /\p{L}/u;

/** The line that says why a command failed, of what it printed: the last
 * that reads as an error, since the last command gives the exit code, and of
 * several in a row the first. Where none does, the first that holds a word. */
function errorLine(output: string): string {
  const lines = splitLines(COLOUR.sub("", output)).filter((l) => strip(l));
  let i = lines.findLastIndex((l) => ERROR_LINE.search(l));
  if (i < 0) return strip(lines.find((l) => LETTER.test(l)) ?? "");
  while (i > 0 && ERROR_LINE.search(lines[i - 1])) i -= 1;
  return strip(lines[i]);
}

/** What a failed call answered, on one line: the first line that says
 * something, the summary of a JSON answer, a shell's exit code with the line
 * that says the error, a plugin's tool's first line with the reason that
 * `reasonOf` reads under it. Cut where it is long: `redact` blanks it before,
 * since a part of a secret is not known for one. */
export function failMessage(
  content: unknown,
  redact: (s: string) => string = (s) => s,
  reasonOf: (text: string) => string | null = () => null,
): string {
  let text = textOf(content);
  // A part that holds no text, or an error as a dict: read as JSON.
  if (
    !text &&
    (Array.isArray(content) ||
      (isDict(content) && (content.error != null || content.message != null || content.summary != null)))
  )
    text = cut(dumps(content), 2000);
  let raw = strip(text);
  const host = raw.startsWith("<tool_use_error>");
  raw = strip(TAG.sub("", raw));
  const [output, code] = codexOutput(raw);
  let exit = code;
  if (output !== raw) {
    raw = strip(output);
    // An MCP tool's answer under Codex's lines: its content, as JSON. A
    // shell's output is read as Claude Code's is, by its first line.
    if (exit === null && (raw.startsWith("[") || raw.startsWith("{"))) {
      let inner = "";
      try {
        inner = textOf(JSON.parse(raw));
      } catch {
        // Not JSON: the output is the message.
      }
      if (inner) raw = strip(inner);
    }
  }
  if (exit === null && raw.startsWith("{")) {
    let j: unknown,
      parsed = true;
    try {
      j = JSON.parse(raw);
    } catch {
      parsed = false;
    }
    if (parsed) {
      let got: unknown = raw;
      if (isDict(j) && typeof j.output === "string" && isDict(j.metadata) && j.error == null && j.summary == null) {
        // A Codex tool's output with its exit code, as JSON.
        got = j.output;
        const code = j.metadata.exit_code;
        if (typeof code === "number" && code !== 0) exit = String(code);
      } else if (isDict(j)) {
        const err = j.error ?? null;
        got = or(j.summary, isDict(err) ? err.message : err, j.message, raw);
      }
      raw = typeof got === "string" ? got : dumps(got ?? null);
    } else {
      const m = JSON_FIELD.search(raw);
      if (m) raw = m[1].replaceAll("\\n", " ").replaceAll('\\"', '"');
    }
  }
  const lines = splitLines(raw).map(strip).filter(Boolean);
  if (exit !== null) lines.unshift(`Exit code ${exit}`);
  if (!lines.length) return (host ? "<tool_use_error>" : "") + "(no message)";
  let msg = lines[0];
  if (EXIT_CODE.fullmatch(msg)) {
    const why = errorLine(exit === null ? raw.slice(msg.length) : raw);
    if (why) msg += " · " + why;
  } else {
    // Blanked whole, before the reason is cut out of it.
    const why = lines.length > 1 ? reasonOf(redact(raw)) : null;
    if (why) msg += " · " + why;
    else if (msg.endsWith(":") && lines.length > 1) msg += " " + lines[1];
  }
  // What the user typed when declining is theirs, like a prompt.
  msg = USER_SAID.sub("\\1 …", msg);
  msg = cut(redact(SPACES.sub(" ", msg)), FAIL_MSG_MAX);
  return (host ? "<tool_use_error>" : "") + msg;
}

const LEADING_TAG = new Pattern(String.raw`^<tool_use_error>`);
const SIGNALER = new Pattern(String.raw`\s*Signaler context:.*`);
const QUOTED = new Pattern(String.raw`"[^"]{0,200}"|'[^']{0,200}'|` + "`[^`]{0,200}`" + String.raw`|«[^»]{0,200}»`);
const PATH = new Pattern(String.raw`(?:~|\.{1,2})?/[\w.@~+-]+(?:/[\w.@~+-]*)+`);
const HEX = new Pattern(String.raw`\b[0-9a-f]{7,}\b`);
const NUMBER = new Pattern(String.raw`\d+(?:[.,:]\d+)*`);

/** The failure rules, each class's with what the plugins add to it. */
export function failures(plugins: Plugin[]): {
  failClass: (msg: string) => string;
  failPattern: (msg: string) => string;
  failReason: (name: string | null, text: string) => string | null;
} {
  const extra = new Map<string, string[]>();
  for (const p of plugins) {
    for (const [cls, pat] of Object.entries(p.FAIL_PATTERNS ?? {})) {
      if (!FAIL_BASE.some(([c]) => c === cls)) {
        throw new BuildError(`plugin ${p.NAME} adds to the failure class ${JSON.stringify(cls)}, which does not exist`);
      }
      if (!extra.has(cls)) extra.set(cls, []);
      extra.get(cls)!.push(pat);
    }
  }
  const rules = FAIL_BASE.map(([cls, pat, flags]): [string, Pattern] => [
    cls,
    new Pattern([pat, ...(extra.get(cls) ?? [])].join("|"), flags),
  ]);
  const substitutions = (key: "FAIL_SUBS" | "FAIL_CLASS_SUBS") =>
    plugins.flatMap((p) => (p[key] ?? []).map(([pat, repl]): [Pattern, string] => [new Pattern(pat), repl]));
  const subs = substitutions("FAIL_SUBS");
  const classSubs = [...subs, ...substitutions("FAIL_CLASS_SUBS")];

  /** What went wrong, read without the names a plugin takes out: a class or
   * a key named after an error, or a timeout, is neither. */
  function failClass(msg: string) {
    let said = msg;
    for (const [rule, repl] of classSubs) said = rule.sub(repl, said);
    for (const [cls, rule] of rules) if (rule.search(said)) return cls;
    return "other";
  }

  /** A failure's message with what varies from one call to the next taken
   * out, so that the same trouble groups. */
  function failPattern(msg: string) {
    let p = LEADING_TAG.sub("", msg);
    p = SIGNALER.sub("", p);
    p = QUOTED.sub("…", p);
    p = PATH.sub("<path>", p);
    p = HEX.sub("<id>", p);
    p = NUMBER.sub("N", p);
    for (const [rule, repl] of subs) p = rule.sub(repl, p);
    return cut(p, 140);
  }

  /** Why a call of a plugin's tool failed, under its answer's first line. */
  const failReason = (name: string | null, text: string) =>
    name === null ? null : (plugins.map((p) => p.failReason?.(name, text)).find((why) => why) ?? null);

  return { failClass, failPattern, failReason };
}
