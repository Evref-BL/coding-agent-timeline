// The tests read their fixtures' transcripts with a store in memory, so that
// none writes to the cache folder of the machine that runs them. A command
// run on a fixture's own environment keeps its store there.
import { CACHE_ENV } from "../../lib/store.ts";

process.env[CACHE_ENV] ??= "off";
