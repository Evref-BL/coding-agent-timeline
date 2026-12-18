// The files a call touched, from its arguments: the hosts' file tools, MCP
// servers of files, Codex's patches and plain shell commands.
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileMatcher, shownPath, touchesOf, type Touched } from "../lib/files.ts";

const at = "/work/shop";
/** A path in this system's form, as a transcript of it gives it; and back
 * in the form the asserts write, without a drive. */
const native = (p: string) => (p.startsWith("/") ? path.resolve(p) : path.normalize(p));
const posix = (p: string) =>
  p
    .replace(/^[A-Za-z]:/, "")
    .split(path.sep)
    .join("/");
const touches = (name: string, input: unknown, cwd: string | null = at) =>
  touchesOf(name, input, cwd).map((t: Touched) => `${t.touch} ${posix(t.path)}`);

test("the hosts' file tools touch the file their arguments name", () => {
  assert.deepEqual(touches("Read", { file_path: "/work/shop/lib/price.ts" }), ["read /work/shop/lib/price.ts"]);
  assert.deepEqual(touches("Edit", { file_path: "lib/price.ts", old_string: "a", new_string: "b" }), [
    "edit /work/shop/lib/price.ts",
  ]);
  assert.deepEqual(touches("Write", { file_path: "/work/shop/README.md", content: "x" }), [
    "edit /work/shop/README.md",
  ]);
  assert.deepEqual(touches("NotebookEdit", { notebook_path: "/work/shop/a.ipynb" }), ["edit /work/shop/a.ipynb"]);
  assert.deepEqual(touches("Grep", { pattern: "total", path: "lib" }), ["search /work/shop/lib"]);
  // A search of the folder it runs in names no file.
  assert.deepEqual(touches("Grep", { pattern: "total" }), []);
  assert.deepEqual(touches("view_image", { path: "/tmp/shot.png" }), ["read /tmp/shot.png"]);
  assert.deepEqual(touches("WebFetch", { url: "https://example.com/a.ts" }), []);
});

test("an MCP server of files touches what its tools name, by their own name", () => {
  assert.deepEqual(touches("mcp__filesystem__read_file", { path: "/work/shop/a.ts" }), ["read /work/shop/a.ts"]);
  assert.deepEqual(touches("mcp__fs__read_multiple_files", { paths: ["/work/a.ts", "/work/b.ts"] }), [
    "read /work/a.ts",
    "read /work/b.ts",
  ]);
  assert.deepEqual(touches("mcp__Desktop_Commander__edit_block", { file_path: "/work/a.ts" }), ["edit /work/a.ts"]);
  assert.deepEqual(touches("mcp__pharo__read_file_info", { path: "/work/a.ts" }), []);
});

test("a Codex patch edits each file it names, a moved file's new name too", () => {
  const patch = [
    "*** Begin Patch",
    "*** Update File: lib/price.ts",
    "@@",
    "-a",
    "+b",
    "*** Add File: lib/tax.ts",
    "+export const TAX = 1;",
    "*** Update File: lib/old.ts",
    "*** Move to: lib/new.ts",
    "*** End Patch",
  ].join("\n");
  assert.deepEqual(touches("apply_patch", patch), [
    "edit /work/shop/lib/price.ts",
    "edit /work/shop/lib/tax.ts",
    "edit /work/shop/lib/old.ts",
    "edit /work/shop/lib/new.ts",
  ]);
  assert.deepEqual(touches("apply_patch", { changes: { "/work/shop/a.ts": {} } }, null), ["edit /work/shop/a.ts"]);
});

test("a plain shell command reads, searches and edits the files its words name", () => {
  const bash = (command: string) => touches("Bash", { command });
  assert.deepEqual(bash("cat lib/price.ts"), ["read /work/shop/lib/price.ts"]);
  assert.deepEqual(bash("sed -n '1,80p' lib/price.ts"), ["read /work/shop/lib/price.ts"]);
  assert.deepEqual(bash("head -n 20 a.ts && tail -5 b.ts"), ["read /work/shop/a.ts", "read /work/shop/b.ts"]);
  assert.deepEqual(bash("nl -ba lib/price.ts | sed -n '10,20p'"), ["read /work/shop/lib/price.ts"]);
  // The pattern is no file, nor the value of an option.
  assert.deepEqual(bash("rg -n -g '*.ts' total lib test"), ["search /work/shop/lib", "search /work/shop/test"]);
  assert.deepEqual(bash("grep -rn -e total -e sum lib"), ["search /work/shop/lib"]);
  assert.deepEqual(bash("rg --files docs"), ["search /work/shop/docs"]);
  assert.deepEqual(bash("find lib test -name '*.ts'"), ["search /work/shop/lib", "search /work/shop/test"]);
  assert.deepEqual(bash("ls -la"), []);
  // Edits: sed -i, BSD's included, tee and a redirection to a file.
  assert.deepEqual(bash("sed -i '' 's/a/b/' lib/price.ts"), ["edit /work/shop/lib/price.ts"]);
  assert.deepEqual(bash("sed -i.bak -e 's/a/b/' a.ts"), ["edit /work/shop/a.ts"]);
  assert.deepEqual(bash("echo done | tee -a log.txt"), ["edit /work/shop/log.txt"]);
  assert.deepEqual(bash("cat > notes.md <<'EOF'\nsome text\nEOF"), ["edit /work/shop/notes.md"]);
  assert.deepEqual(bash("npm test > /dev/null 2>&1"), []);
  // cd moves the folder for what follows.
  assert.deepEqual(bash("cd lib && cat price.ts"), ["read /work/shop/lib/price.ts"]);
  assert.deepEqual(bash("cat ~/notes.md"), [`read ${posix(os.homedir())}/notes.md`]);
});

test("a shell word with a variable, a substitution or a glob names no file", () => {
  const bash = (command: string) => touches("Bash", { command });
  assert.deepEqual(bash('cat "$FILE" lib/*.ts $(ls) `pwd`/a.ts'), []);
  // In single quotes, $ is a character.
  assert.deepEqual(bash("cat 'price$.ts'"), ["read /work/shop/price$.ts"]);
  // Anything else run is no read: an interpreter, git, npm.
  assert.deepEqual(bash("python3 script.py data.csv && git diff lib/price.ts && npm test"), []);
});

test("Codex's shell commands are read as Claude Code's are, in the folder they ran in", () => {
  assert.deepEqual(touches("exec_command", { cmd: "sed -n '1,40p' lib/price.ts" }, "/work/shop"), [
    "read /work/shop/lib/price.ts",
  ]);
  assert.deepEqual(touches("shell", { command: ["bash", "-lc", "cat a.ts"] }, "/work/shop"), ["read /work/shop/a.ts"]);
  // Where the folder is not known, a relative path stays as written.
  assert.deepEqual(touches("Bash", { command: "cat lib/a.ts /etc/hosts" }, null), ["read lib/a.ts", "read /etc/hosts"]);
});

test("the same file touched the same way counts once", () => {
  assert.deepEqual(touches("Bash", { command: "cat a.ts && head a.ts" }), ["read /work/shop/a.ts"]);
});

test("a path shows from the session's folder, else from the home folder", () => {
  const shown = (p: string, folder: string) => posix(shownPath(native(p), native(folder)));
  assert.equal(shown("/work/shop/lib/a.ts", "/work/shop"), "lib/a.ts");
  assert.equal(shown("/work/shop", "/work/shop"), ".");
  assert.equal(shown("/work/shopper/a.ts", "/work/shop"), "/work/shopper/a.ts");
  assert.equal(shownPath(path.join(os.homedir(), "x", "a.ts"), native("/work/shop")), path.join("~", "x", "a.ts"));
  assert.equal(shown("lib/a.ts", "/work/shop"), "lib/a.ts");
});

test("a file asked for matches its whole path, or any path ending with it", () => {
  const matches = (asked: string, p: string) => fileMatcher([asked])!(native(p));
  assert.ok(matches("lib/store.ts", "/work/shop/lib/store.ts"));
  assert.ok(matches("lib/store.ts", "/work/shop/.worktrees/try/lib/store.ts"));
  assert.ok(matches("lib/store.ts", "lib/store.ts"));
  assert.ok(!matches("lib/store.ts", "/work/shop/lib/mystore.ts"));
  assert.ok(matches("/work/shop/lib/store.ts", "/work/shop/lib/store.ts"));
  assert.ok(!matches("/work/shop/lib/store.ts", "/work/other/lib/store.ts"));
  assert.ok(matches("./lib/", "/work/shop/lib"));
  assert.equal(fileMatcher([" "]), null);
});

test("after a cd to a folder no word names plainly, a relative path names no file", () => {
  const bash = (command: string) => touches("Bash", { command });
  assert.deepEqual(bash('cd "$TMPDIR" && cat price.ts /etc/hosts'), ["read /etc/hosts"]);
  assert.deepEqual(bash("cd $(git rev-parse --show-toplevel) && cat a.ts"), []);
  assert.deepEqual(bash("cd - && cat a.ts"), []);
  assert.deepEqual(bash("pushd lib && popd && cat a.ts"), []);
  assert.deepEqual(bash("cd && cat a.ts"), []);
  // A subshell's cd is left where it ends; a cd to a whole path is known.
  assert.deepEqual(bash("(cd $X && ls) && cat a.ts"), ["read /work/shop/a.ts"]);
  assert.deepEqual(bash("cd $X && cd /work/other && cat a.ts"), ["read /work/other/a.ts"]);
  // Where the call's folder is not known, a cd from it to a relative folder
  // is not either.
  assert.deepEqual(touches("Bash", { command: "cd lib && cat a.ts" }, null), []);
  assert.deepEqual(touches("Bash", { command: "cd /abs && cat a.ts" }, null), ["read /abs/a.ts"]);
});

test("an option's value is no file, nor the pattern an option did not give", () => {
  const bash = (command: string) => touches("Bash", { command });
  assert.deepEqual(bash("fd -e ts price src"), ["search /work/shop/src"]);
  assert.deepEqual(bash("fd -e ts -x cat {}"), []);
  assert.deepEqual(bash("grep -rn --include '*.ts' total lib"), ["search /work/shop/lib"]);
  assert.deepEqual(bash("grep -rn --exclude-dir node_modules total lib"), ["search /work/shop/lib"]);
  assert.deepEqual(bash("rg -r '$1' 'foo(\\d)' src"), ["search /work/shop/src"]);
  assert.deepEqual(bash("rg -d 2 total src"), ["search /work/shop/src"]);
  assert.deepEqual(bash("ls -I node_modules lib"), ["search /work/shop/lib"]);
  assert.deepEqual(bash("less +G log.txt && more +10 a.txt && less -p foo b.txt"), [
    "read /work/shop/log.txt",
    "read /work/shop/a.txt",
    "read /work/shop/b.txt",
  ]);
  assert.deepEqual(bash("sed -i .bak 's/a/b/' f.ts"), ["edit /work/shop/f.ts"]);
  assert.deepEqual(bash("sed -I '' 's/a/b/' f.ts"), ["edit /work/shop/f.ts"]);
  assert.deepEqual(bash("sed -i 's/a/b/' f.ts"), ["edit /work/shop/f.ts"]);
});

test("a comparison is no redirection", () => {
  const bash = (command: string) => touches("Bash", { command });
  assert.deepEqual(bash("if (( n > 5 )); then cat a.ts; fi"), ["read /work/shop/a.ts"]);
  assert.deepEqual(bash("[[ $n > 10 ]] && echo big"), []);
  assert.deepEqual(bash("(( count > limit )) || echo x > out.txt"), ["edit /work/shop/out.txt"]);
});

test("a word that names no file plainly, or a device, names none", () => {
  const bash = (command: string) => touches("Bash", { command });
  assert.deepEqual(bash("ls | xargs -I{} cat {}"), []);
  assert.deepEqual(bash("find . -name x | xargs -I % cat %"), ["search /work/shop"]);
  assert.deepEqual(bash("cat lib/{a,b}.ts"), []);
  assert.deepEqual(bash("cat a.ts>b.ts"), []);
  assert.deepEqual(bash("cat ~other/a.ts"), []);
  assert.deepEqual(bash("echo x | tee /dev/stderr && head -c 32 /dev/urandom"), []);
});

test("a command Codex ran without a shell takes its words as given", () => {
  assert.deepEqual(touches("exec_command", { cmd: ["cat", "my notes.md"] }), ["read /work/shop/my notes.md"]);
  assert.deepEqual(touches("shell", { command: ["rg", "-n", "price total", "src"] }), ["search /work/shop/src"]);
});

test("only an MCP server of this machine's files touches them", () => {
  assert.deepEqual(touches("mcp__claude-artifacts__read_file", { slug: "x", path: "index.html" }), []);
  assert.deepEqual(touches("mcp__gitlab__search_files", { path: "lib" }), []);
  assert.deepEqual(touches("mcp__plugin_x_filesystem__write_file", { path: "/work/a.ts" }), ["edit /work/a.ts"]);
});

test("a file asked for above the folder matches from where it names one", () => {
  assert.ok(fileMatcher(["../lib/a.ts"])!(native("/work/shop/lib/a.ts")));
  assert.throws(() => fileMatcher(["."]), /takes a file/);
  assert.throws(() => fileMatcher(["../"]), /takes a file/);
});
