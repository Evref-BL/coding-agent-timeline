// The hosts' readers, by the name of their host.
import type { HostName, SourceReader } from "../sources.ts";
import { claude } from "./claude.ts";

/** The readers, by host. */
export const READERS: Record<HostName, SourceReader> = { claude };
