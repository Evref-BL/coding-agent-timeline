// The hosts' readers, by the name of their host.
import type { HostName, SourceReader } from "../sources.ts";
import { antigravity } from "./antigravity.ts";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import { copilot } from "./copilot.ts";

/** The readers, by host. */
export const READERS: Record<HostName, SourceReader> = { claude, codex, copilot, antigravity };
