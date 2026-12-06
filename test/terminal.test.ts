import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { linkTo, openFile, opener, showsLinks } from "../lib/terminal.ts";

const tty = { isTTY: true },
  pipe = { isTTY: false };

test("a terminal shows links, unless it says it shows none; FORCE_HYPERLINK decides first", () => {
  assert.equal(showsLinks(tty, { TERM: "xterm-256color" }, "darwin"), true);
  assert.equal(showsLinks(tty, { TERM_PROGRAM: "Apple_Terminal" }, "darwin"), true);
  assert.equal(showsLinks(pipe, {}, "linux"), false);
  assert.equal(showsLinks(tty, { TERM: "dumb" }, "linux"), false);
  assert.equal(showsLinks(tty, { CI: "true" }, "linux"), false);
  // On Windows, only the terminals known to show them.
  assert.equal(showsLinks(tty, {}, "win32"), false);
  assert.equal(showsLinks(tty, { WT_SESSION: "x" }, "win32"), true);
  assert.equal(showsLinks(tty, { TERM_PROGRAM: "vscode" }, "win32"), true);
  assert.equal(showsLinks(pipe, { FORCE_HYPERLINK: "1" }, "linux"), true);
  assert.equal(showsLinks(tty, { FORCE_HYPERLINK: "0" }, "darwin"), false);
  assert.equal(showsLinks(tty, { FORCE_HYPERLINK: "false" }, "darwin"), false);
  assert.equal(showsLinks(tty, { FORCE_HYPERLINK: "" }, "darwin"), true);
});

test("a path is printed as it is, and links to its file URL", () => {
  const on = { FORCE_HYPERLINK: "1" };
  // A path of the machine the test runs on: on Windows, its URL holds a drive.
  const file = path.resolve("/tmp", "my reports", "report-1.html"),
    url = pathToFileURL(file).href;
  assert.match(url, /^file:\/\/\/.*\/my%20reports\/report-1\.html$/);
  assert.equal(linkTo(file, pipe, on, "darwin"), `\x1b]8;;${url}\x1b\\${file}\x1b]8;;\x1b\\`);
  assert.equal(linkTo("/tmp/report-1.html", pipe, {}, "darwin"), "/tmp/report-1.html");
  // A control character in the path would end the link: it stays text.
  assert.equal(linkTo("/tmp/a\x1bb.html", pipe, on, "darwin"), "/tmp/a\x1bb.html");
});

test("a file opens with the system's opener, which answers whether it started", async () => {
  assert.deepEqual(opener("/tmp/report-1.html", "darwin"), ["open", ["/tmp/report-1.html"]]);
  assert.deepEqual(opener("C:\\r\\report-1.html", "win32"), ["explorer.exe", ["C:\\r\\report-1.html"]]);
  assert.deepEqual(opener("/tmp/report-1.html", "linux"), ["xdg-open", ["/tmp/report-1.html"]]);
  assert.equal(await openFile("/tmp/report-1.html", [process.execPath, ["-e", ""]]), true);
  assert.equal(await openFile("/tmp/report-1.html", ["no-such-opener-here", []]), false);
});
