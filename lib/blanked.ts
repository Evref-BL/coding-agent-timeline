// A page's data blanked before someone else sees it, and who this machine's user
// is, which is blanked in it. redact.ts says what is blanked, and how.
import { execFileSync } from "node:child_process";
import os from "node:os";
import { mapTexts, type PageData } from "./data.ts";
import { blankedWith, redactor, type Redactor, type Who } from "./redact.ts";

/** What identifies this machine and its user, which a report blanks. */
export function identity(): Required<Who> {
  let name = "";
  try {
    name = execFileSync("git", ["config", "--get", "user.name"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
  } catch {}
  let user = "";
  try {
    user = os.userInfo().username;
  } catch {}
  return { home: os.homedir(), users: [user, name], host: os.hostname() };
}

/** The data of a page, what it shows blanked by `redact`. */
export const blanked = (data: PageData, redact: Redactor): PageData => blankedWith(mapTexts(data, redact), redact);

/**
 * The data of a page blanked as a report's is, for a tool that shows it to
 * someone else: what identifies the machine it was built on and its user, or
 * `who`, the emails and what is shaped like a secret. It leaves out how the
 * page was looked at, which names the lanes. A best effort, as a report's.
 */
export function redacted(data: PageData, who: Who = data.who ?? identity()): PageData {
  const out = blanked(data, redactor(who));
  delete out.init;
  delete out.who;
  return out;
}
