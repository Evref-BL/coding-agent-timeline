import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import { fromText, toText } from "../lib/packing.ts";
import { packData, unpackData } from "../lib/page-file.ts";

const ESCAPED = /[\0\n\r<]/;
/** Whether a character is one the text is written in: ASCII, or a letter
 * from U+0100 to U+02FF or U+0370 to U+0373. */
const written = (c: number) => c < 0x80 || (c >= 0x100 && c < 0x300) || (c >= 0x370 && c < 0x374);

test("seven-bit text gives back every byte, and holds nothing HTML changes or reads as markup", () => {
  // Every length up to a few groups, with the bytes whose groups are escaped
  // (0, 10, 13, 60 in seven bits) at every place, the last group among them.
  const hard = [0, 0x0a, 0x14, 0x1a, 0x28, 0x78, 0x0d, 0x3c, 0xf0, 0xff, 0x01];
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
  for (let n = 0; n <= 40; n++)
    for (let trial = 0; trial < 300; trial++) {
      const bytes = Uint8Array.from({ length: n }, () => (next() % 3 ? hard[next() % hard.length] : next() % 256));
      const text = toText(bytes);
      assert.doesNotMatch(text, ESCAPED);
      for (let k = 0; k < text.length; k++) assert.ok(written(text.charCodeAt(k)));
      assert.equal(text.normalize("NFC"), text);
      assert.deepEqual(fromText(text), bytes, `${n} bytes: ${bytes.join(",")}`);
    }
  assert.equal(toText(new Uint8Array(0)), "");
  const large = Uint8Array.from({ length: 200_000 }, () => next() % 256);
  assert.deepEqual(fromText(toText(large)), large);
  // 1.143 bytes of the page for a byte, as UTF-8.
  assert.ok(Buffer.byteLength(toText(large)) <= Math.ceil((large.length * 8) / 7) + 1);
});

test("seven-bit text refuses what it does not write", () => {
  for (const text of ["a\0b", "a\nb", "a\rb", "a<b", "\u00ff", "\u0300", "\u0374", "\u0400", "\u0370a"])
    assert.throws(() => fromText(text), RangeError, JSON.stringify(text));
});

test("a page's data reads as the build packs it, and as pages before 0.9 hold it", () => {
  const json = JSON.stringify({ v: 1, text: "<script> & </script>\r\n".repeat(500) });
  const built = packData(json);
  assert.equal(unpackData(built), json);
  // It does not start as base64 does: the first seven bits of gzip's magic
  // number are a control character.
  assert.equal(built.charCodeAt(0), 0x0f);
  assert.equal(unpackData(zlib.gzipSync(json).toString("base64")), json);
  assert.equal(unpackData(`\n  ${zlib.gzipSync(json).toString("base64")}\n`), json);
  // One line, which no rewriting of line ends changes.
  assert.doesNotMatch(built, /[\n\r]/);
});
