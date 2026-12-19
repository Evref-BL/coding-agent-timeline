// What a report blanks before anyone sees it: the home folder becomes ~, and
// the user's name, the machine's name, whose another home folder is, emails and
// strings shaped like keys and tokens become "[redacted <what>]". It is a best
// effort: no pattern catches every secret, and the page says so.
// The page blanks what it shares by a link in the same way, so this module runs
// in a browser: what needs this machine is in blanked.ts.
import type { PageData } from "./data.ts";

/** The marks a blanked string leaves, which the page counts. */
export const BLANKED = /\[redacted (?:secret|email|user|host)\]/g;

// Key and token patterns, a subset of gitleaks's rules
// (https://github.com/gitleaks/gitleaks, config/gitleaks.toml),
// MIT License, Copyright (c) 2019 Zachary Rice.
const TOKENS = [
  /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----(?:[^]*?-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----|[A-Za-z0-9+/=\s]*)/g,
  /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/g, // AWS
  /\bgh[pousr]_[0-9a-zA-Z]{36}\b/g,
  /\bgithub_pat_\w{82}\b/g, // GitHub
  /\bgl(?:pat|ptt|dt|rt|cbt|imt|soat|ffct|agent|oas)-[\w-]{20,}/g, // GitLab
  /\bxox[abeoprs]-[\w-]{10,}/g,
  /\bxapp-\d-[\w-]{10,}/g,
  /hooks\.slack\.com\/(?:services|workflows|triggers)\/[\w+/]{20,}/g, // Slack
  /\bsk-ant-[\w-]{20,}/g, // Anthropic
  /\bsk-(?:proj|svcacct|admin)-[\w-]{20,}/g,
  /\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/g, // OpenAI
  /\bAIza[\w-]{35}(?![\w-])/g, // Google
  /\b(?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99}\b/g, // Stripe
  /\bnpm_[a-zA-Z0-9]{36}\b/g,
  /\bpypi-AgEIcHlwaS5vcmc[\w-]{50,}/g, // npm, PyPI
  /\bhf_[a-zA-Z]{34}\b/g, // Hugging Face
  /\bSG\.[\w-]{22}\.[\w-]{43}(?![\w-])/g, // SendGrid
  /\bdo[por]_v1_[a-f0-9]{64}\b/g, // DigitalOcean
  /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g, // Shopify
  /\bATATT3[\w=-]{186}/g, // Atlassian
  /\bey[a-zA-Z0-9]{17,}\.ey[a-zA-Z0-9/\\_-]{17,}\.(?:[a-zA-Z0-9/\\_-]{10,}={0,2})?/g, // JSON web tokens
];
// The start of one where the text was cut, as a call's label: no pattern above
// knows it, and it may lack little of the whole.
const CUT_TOKEN =
  /\b(?:(?:gh[pousr]_|github_pat_|gl(?:pat|ptt|dt|rt|cbt|imt|soat|ffct|agent|oas)-|xox[abeoprs]-|xapp-\d-|sk-(?:ant|proj|svcacct|admin)-|sk-|AIza|(?:sk|rk)_(?:test|live|prod)_|npm_|pypi-|hf_|SG\.|do[por]_v1_|shp(?:at|ca|pa|ss)_|ATATT3)([\w.=-]{8,250})|(?:AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{8,15}|ey[a-zA-Z0-9]{17,}(?:\.[\w/\\-]{0,2000}){1,2})(?=…?$)/g;
const CUT_USERINFO = /\b([a-z][\w+.-]{0,30}:\/\/)[^\s:@/]{1,200}:(?!\d+…)[^\s@/]{1,200}(?=…$)/gi;
// What tells a key from a name, as npm_config: digits, or letters of both cases.
const MIXED = /\d|[a-z].*[A-Z]|[A-Z].*[a-z]/;
// An Authorization header's credentials.
const SCHEME = /\b(Bearer|Basic|ApiKey|Token)(\s+)[\w.~+/-]{16,}=*/gi;
// A URL's user and password.
const USERINFO = /\b([a-z][\w+.-]{0,30}:\/\/)[^\s:@/]{1,200}:[^\s@/]{1,200}@/gi;
// A value named like a secret: a password of six characters or more that is
// not a word, or a key or token of sixteen or more that looks random.
const PASSWORD = /passw(?:or)?d|pwd|passphrase/i,
  KEYISH = /key|secret|token|cred|auth/i;
// Bounded, as the email's parts below, so that a long run of letters takes
// no more than linear time. Quotes, also escaped ones, and Markdown's marks
// may be around each.
const NAMED =
  /([\w.-]{0,40}(?:passw(?:or)?d|pwd|passphrase|key|secret|token|cred|auth)[\w.-]{0,40})(["'`*\\]{0,4}[ \t]*(?:=|:=|:|=>)["'`*\\]{0,4}[ \t]*["'`*\\]{0,4})([\w.~+/=@!%^&*-]{6,300})/gi;
const EMAIL = /\b[\w.%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,8}\.[a-z]{2,24}\b/gi;
// Account and machine names that tell nobody apart, and words a log holds
// anyway, such as Mac in "Mac OS".
const GENERIC = new Set([
  "root",
  "user",
  "admin",
  "administrator",
  "ubuntu",
  "runner",
  "runneradmin",
  "vagrant",
  "ec2-user",
  "guest",
  "dev",
  "node",
  "app",
  "docker",
  "default",
  "test",
  "localhost",
  "mac",
  "macbook",
  "macbook-pro",
  "macbook-air",
  "imac",
  "mac-mini",
  "mac-studio",
  "mac-pro",
  "pc",
  "desktop",
  "laptop",
  "linux",
  "debian",
  "fedora",
  "raspberrypi",
  "windows",
  "shared",
  "public",
  "linuxbrew",
  // The hosts, which the data names too.
  "claude",
  "codex",
  "copilot",
  "antigravity",
]);
// Another home folder than the user's, as on a machine the session reached:
// where a full path starts, which an address's path does not, and up to its
// name, which no variable, pattern or number is. A web application's own path,
// as /home/pricing, reads as one.
const NAME = String.raw`[\p{L}_][^\p{Cc}\\/\s"'\x60:;,)<>|[\]]*`;
const UNIX_HOME = new RegExp(
  // After JSON's escaped line break, a terminal's colour, a C compiler's
  // option, or what else a path may follow.
  String.raw`((?:(?<![\w.~%/-])|(?<=\\[nrt]|\[[\d;]{0,20}m|file:\/\/|\/@fs|(?:^|\s)-[A-Za-z]))` +
    String.raw`(?:(?:\/[\w.-]+){0,3}\/(?:Users|home)|(?:\/mnt)?\/[a-z]\/users)\/+)(${NAME})`,
  "gu",
);
// A Windows name may hold spaces, where the path goes on or a quote ends it.
const WINDOWS_HOME = new RegExp(
  String.raw`((?:\b[A-Z](?::|%3A)[\\/]+Users|[\\/]{2}wsl(?:\$|\.localhost)[\\/]+[\w.-]+[\\/]+home)([\\/]+))` +
    String.raw`([\p{L}_][^\\/:*?"'\x60<>|\s[\]&;]*(?: [^\\/:*?"'\x60<>|\s[\]&;…]+){1,3}(?=\2|["'…])|${NAME})`,
  "giu",
);
// And as Claude Code names a project's folder after its path, where the name
// ends nowhere that shows: all of it goes.
const DASHED_HOME = new RegExp(String.raw`(?<=^|[\\/\s"'\x60:;,(=])((?:[A-Za-z]-)?-(?:Users|home)-)(${NAME})`, "gu");

/** What a report blanks: the home folder, the user's names and the machine's. */
export interface Who {
  home?: string;
  users?: string[];
  host?: string;
}

/** A function blanking a string, which leaves anything else as it is. */
export interface Redactor {
  <T>(s: T): T;
  /** How many strings it blanked. */
  count: number;
  /** The names of the home folders it met, in lower case. */
  homes: Set<string>;
  /** A value, its strings blanked. */
  deep: <T>(v: T) => T;
  /** A call's arguments, blanked, their names too, and a value whose name says it is a secret. */
  args: (v: unknown, key?: string) => unknown;
}

/** The entropy of a string, in bits per character. */
export function entropy(s: string): number {
  const n = new Map<string, number>();
  for (const c of s) n.set(c, (n.get(c) ?? 0) + 1);
  let h = 0;
  for (const k of n.values()) h -= (k / s.length) * Math.log2(k / s.length);
  return h;
}

// Code rather than a value: a path, or a name such as this.data.token with
// no digit in it.
const codeLike = (v: string) => /^[./~]/.test(v) || (/^[A-Za-z_$][\w$.]*$/.test(v) && !/\d/.test(v));

/** Whether a value under `name` is to be blanked. */
function secretValue(name: string, value: string): boolean {
  if (codeLike(value)) return false;
  if (PASSWORD.test(name)) return value.length >= 6;
  return KEYISH.test(name) && value.length >= 16 && entropy(value) >= 3.5;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The user's names a redactor blanks: each of three characters or more
 * that tells someone apart, and a name of several parts also as handles and
 * addresses write it: jane.doe, jane-doe, jane_doe, janedoe. */
export const namesOf = (users: readonly string[]) => [
  ...new Set(
    users
      .flatMap((u) => {
        const parts = u
          .trim()
          .split(/[\s._-]+/)
          .filter(Boolean);
        return parts.length < 2 ? [u.trim()] : [" ", ".", "-", "_", ""].map((j) => parts.join(j));
      })
      .filter((u) => u.length >= 3 && !GENERIC.has(u.toLowerCase())),
  ),
];
// A text or any start of it, at least its first character: abc, ab or a. A
// label is cut between characters, whatever they are.
const nested = (s: string) =>
  // oxlint-disable-next-line typescript/no-misused-spread -- a cut may fall inside a grapheme
  [...s].reduceRight((rest, c, i) => (i ? `(?:${escape(c)}${rest})?` : escape(c) + rest), "");
// A name standing on its own: not part of a longer name, path or address.
const word = (s: string) => new RegExp(`(?<![\\w.-])${escape(s)}(?![\\w-]|\\.\\w)`, "gi");

/** A function blanking secrets only, as the agents' commands print what the
 * sessions hold: a key printed lands in another transcript. */
export const secretsRedactor = (): Redactor => redactor({}, { people: false });

/** A function blanking what identifies `home`, `users` and `host`, secrets,
 * and, unless `people` is false, emails and whose the other home folders are,
 * in a string, which counts what it blanked in `redact.count`. */
export function redactor(
  { home = "", users = [], host = "" }: Who = {},
  { people: others = true }: { people?: boolean } = {},
): Redactor {
  // The home folder as paths write it: with either slash, doubled in JSON,
  // as Git Bash writes a Windows drive, and as Claude Code names a project's
  // folder after it, each character but letters and digits a dash.
  const homes = new Set<string>();
  let dashed = "";
  if (home.length > 1) {
    const fwd = home.replaceAll("\\", "/");
    homes.add(home).add(fwd).add(home.replaceAll("\\", "\\\\"));
    const drive = /^([a-z]):\//i.exec(fwd);
    if (drive) homes.add(`/${drive[1].toLowerCase()}/${fwd.slice(3)}`);
    dashed = home.replace(/[^a-zA-Z0-9]/g, "-");
  }
  const homeRe = homes.size
    ? new RegExp(
        [
          ...[...homes].sort((a, b) => b.length - a.length).map((h) => `${escape(h)}(?![\\w.-])`),
          `${escape(dashed)}(?![a-zA-Z0-9])`,
        ].join("|"),
        "gi",
      )
    : null;
  // The home folder where a label cut its last name, as "cd /Users/jane.d…",
  // in each of those forms: it reads ~… as the whole reads ~, not as another's.
  const last = homes.size ? (home.split(/[\\/]/).at(-1) ?? "") : "";
  const cutRe = last
    ? new RegExp(
        `(?:${[...homes, dashed]
          .map((h) => escape(h.slice(0, -last.length)) + nested(h.slice(-last.length)))
          .join("|")})…`,
        "gi",
      )
    : null;
  const names = namesOf(users);
  const hostNames = new Set<string>();
  if (host) {
    const h = host.replace(/\.(?:local|lan|home|localdomain)$/i, "");
    for (const x of [host, h]) if (x.length >= 3 && !GENERIC.has(x.toLowerCase())) hostNames.add(x);
  }
  const people = names.sort((a, b) => b.length - a.length).map(word);
  const machines = [...hostNames].sort((a, b) => b.length - a.length).map(word);

  const redact = ((v: unknown) => {
    if (typeof v !== "string" || !v) return v;
    let s = v;
    const blank = (what: string) => () => {
      redact.count++;
      return `[redacted ${what}]`;
    };
    for (const re of TOKENS) s = s.replace(re, blank("secret"));
    s = s.replace(CUT_TOKEN, (m: string, rest?: string) => (rest && !MIXED.test(rest) ? m : blank("secret")()));
    s = s.replace(CUT_USERINFO, (_: string, scheme: string) => scheme + blank("secret")());
    s = s.replace(SCHEME, (_: string, scheme: string, space: string) => {
      redact.count++;
      return `${scheme}${space}[redacted secret]`;
    });
    s = s.replace(USERINFO, (_: string, scheme: string) => {
      redact.count++;
      return `${scheme}[redacted secret]@`;
    });
    s = s.replace(NAMED, (m: string, name: string, sep: string, value: string) => {
      if (value.startsWith("[redacted") || !secretValue(name, value)) return m;
      redact.count++;
      return `${name}${sep}[redacted secret]`;
    });
    if (others) s = s.replace(EMAIL, (m) => (/^(?:no-?reply|git)@/i.test(m) ? m : blank("email")()));
    if (homeRe) s = s.replace(homeRe, "~");
    if (cutRe) s = s.replace(cutRe, "~…");
    if (others)
      for (const re of [UNIX_HOME, WINDOWS_HOME, DASHED_HOME])
        s = s.replace(re, (m: string, before: string, ...groups: string[]) => {
          const name = (re === WINDOWS_HOME ? groups[1] : groups[0]).toLowerCase();
          if (GENERIC.has(re === DASHED_HOME ? name.split("-")[0] : name)) return m;
          if (re !== DASHED_HOME) redact.homes.add(name);
          return before + blank("user")();
        });
    for (const re of people) s = s.replace(re, blank("user"));
    for (const re of machines) s = s.replace(re, blank("host"));
    return s;
  }) as Redactor;
  redact.count = 0;
  redact.homes = new Set(home ? [home.split(/[\\/]/).at(-1)!.toLowerCase()] : []);
  redact.deep = <T>(v: T): T =>
    (typeof v === "string"
      ? redact(v)
      : Array.isArray(v)
        ? v.map(redact.deep)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact.deep(x)]))
          : v) as T;
  redact.args = (v: unknown, key = ""): unknown => {
    if (typeof v === "string" || typeof v === "number") {
      const said = String(v);
      if (key && !said.startsWith("[redacted") && secretValue(key, said)) {
        redact.count++;
        return "[redacted secret]";
      }
      return redact(v);
    }
    if (Array.isArray(v)) return v.map((x) => redact.args(x, key));
    if (v && typeof v === "object") {
      // A value that stands beside its name, or under it: {name: "TOKEN", value: …}, {token: {value: …}}.
      const { name, key: other } = v as Record<string, unknown>;
      const beside = [name, other].find((x) => typeof x === "string") as string | undefined;
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [redact(k), redact.args(x, /^value$/i.test(k) ? (beside ?? key) : k)]),
      );
    }
    return v;
  };
  return redact;
}

/** What is kept by name, the names blanked by `redact`. */
const keyed = <T>(of: Record<string, T>, redact: (key: string) => string): Record<string, T> =>
  Object.fromEntries(Object.entries(of).map(([k, x]) => [redact(k), x]));

/** The data of a page, what it shows blanked by `redact`: its addresses, what
 * a report holds in depth and what is named by more than its text. `out` is
 * the data with its texts blanked. */
export function blankedWith(out: PageData, redact: Redactor): PageData {
  // Blanked, an address leads nowhere, but the page reads an address there.
  const address = (u: string) => redact(u).replace(BLANKED, encodeURIComponent);
  const linked = <T extends { u: string }>(x: T): T => ({ ...x, u: address(x.u) });
  return {
    ...out,
    // A session started in a home folder has its name for its project.
    projects: out.projects.map((p) => (redact.homes.has(p.toLowerCase()) ? "[redacted user]" : p)),
    prompts: out.prompts.map((p) => (p.mr ? { ...p, mr: keyed(p.mr, redact) } : p)),
    prs: out.prs.map(linked),
    releases: out.releases.map(linked),
    commitUrls: keyed(
      Object.fromEntries(Object.entries(out.commitUrls).map(([repo, u]) => [repo, address(u)])),
      redact,
    ),
    // A fact's value is a secret when its label says so, as an argument's is.
    ...(out.evidence && {
      evidence: out.evidence.map((x) =>
        x.facts
          ? { ...x, facts: x.facts.map(([label, v]): [string, string] => [label, redact.args(v, label) as string]) }
          : x,
      ),
    }),
    ...(out.depth && { depth: { ...out.depth, args: out.depth.args.map((a) => redact.args(a)) } }),
  };
}

/** The data of a page with every string in it blanked by `redact`, how it is
 * looked at too, for the page to share. The contract, which tells a text from
 * a word of the data's own, is too large for the page: those that the page
 * reads are put back, as a user can have one for a name. */
export function blankedWhole(data: PageData, redact: Redactor): PageData {
  const out = blankedWith(redact.deep(data), redact);
  out.sessions.forEach((s, i) => data.sessions[i].host && (s.host = data.sessions[i].host));
  out.prs.forEach((p, i) => {
    p.st = data.prs[i].st;
    if (p.by) p.by = data.prs[i].by;
  });
  out.commits.forEach((c, i) => c[7] && (c[7] = data.commits[i][7]));
  for (const [name, plugin] of Object.entries(out.plugins))
    plugin.resources.forEach((t, i) => (t.key = data.plugins[name].resources[i].key));
  if (out.prices) out.prices.ref = data.prices!.ref;
  if (out.init) {
    // A lane, and a marker's item, hold a project's name: KEY/PROJECT/NAME.
    const lane = (k: string) =>
      k.replace(/^((?:x:)?[a-z][\w-]*\/)([^/]+)(?=\/)/i, (m, before: string, project: string) =>
        redact.homes.has(project.toLowerCase()) ? `${before}[redacted user]` : m,
      );
    const lanes = <T>(v: T): T =>
      (typeof v === "string"
        ? lane(v)
        : Array.isArray(v)
          ? v.map(lanes)
          : v && typeof v === "object"
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lanes(x)]))
            : v) as T;
    const { heights, colors } = out.init;
    const named = <V>(of: Record<string, V>) => keyed(of, (k) => lane(redact(k)));
    out.init = {
      ...lanes(out.init),
      ...(heights && { heights: named(heights) }),
      ...(colors && { colors: named(colors) }),
    };
  }
  return out;
}
