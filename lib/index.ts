/**
 * What the package promises to other tools: the report command as a
 * function, for a tool to make its own report command of, giving the
 * evidence it knows of this machine; the data of a page or report, as the
 * page reads it, for a tool to check what its report holds or to show it its
 * own way; and that data blanked as a report's, to show it to others. The
 * command line is the rest.
 */
import type { PageData } from "./data.ts";
import { readPageFile } from "./page-file.ts";

export { report } from "./cli.ts";
export type { PageData } from "./data.ts";
export { redacted } from "./blanked.ts";
export type { Who } from "./redact.ts";

/** The data of the page or report in `file`, as the page reads it, from
 * any packing a page of this data's version holds. It throws an error that
 * says why where the file is no page of the timeline, is of another version
 * of its data, or holds what the page cannot read. */
export function pageData(file: string): PageData {
  return readPageFile(file).data;
}
