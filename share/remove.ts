/** Stops a link that somebody reports: `OPERATOR=<secret> npm run remove -- <link>`. */
import { stopSharing } from "../browser/share.ts";

const { OPERATOR: stop } = process.env;
const link = process.argv[2];
if (stop === undefined || link === undefined) throw new Error("Usage: OPERATOR=<secret> npm run remove -- <link>");
await stopSharing({ link, stop });
console.log("Nobody can open this link any more.");
