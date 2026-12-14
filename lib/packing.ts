// The page's packed data as text: seven bits a character, 1.143 bytes of
// the page for a byte, where base64 takes 1.333. The build, the page and
// an export write it; the page and `open` read it.
//
// A group of seven bits is its own character, unless HTML would change it
// (NUL, CR), read it as markup ("<"), or it would end a line (LF): then it
// goes, with the group after it, in one letter from U+0100 to U+02FF, two
// bytes in UTF-8. The last group, when it is one of those, goes alone in a
// letter from U+0370. The text is one line, the same in NFC: an editor that
// trims lines or normalizes Unicode leaves it whole.

const ESCAPED = [0x00, 0x0a, 0x0d, 0x3c],
  FROM = 0x100,
  LAST = 0x370;
const escape = new Int8Array(128).fill(-1);
ESCAPED.forEach((c, i) => (escape[c] = i));

/** `bytes` as text the page's data element holds. */
export function toText(bytes: Uint8Array): string {
  const parts: string[] = [],
    chunk = new Uint16Array(0x8000);
  let n = 0;
  const put = (c: number) => {
    chunk[n++] = c;
    if (n === chunk.length) {
      parts.push(String.fromCharCode(...chunk));
      n = 0;
    }
  };
  const groups = Math.ceil((bytes.length * 8) / 7);
  let acc = 0,
    bits = 0,
    i = 0,
    held = -1;
  for (let g = 0; g < groups; g++) {
    if (bits < 7) {
      acc = (acc << 8) | (i < bytes.length ? bytes[i] : 0);
      i++;
      bits += 8;
    }
    bits -= 7;
    const v = (acc >> bits) & 127;
    acc &= (1 << bits) - 1;
    if (held >= 0) {
      put(FROM + (held << 7) + v);
      held = -1;
    } else if (escape[v] >= 0) held = escape[v];
    else put(v);
  }
  if (held >= 0) put(LAST + held);
  parts.push(String.fromCharCode(...chunk.subarray(0, n)));
  return parts.join("");
}

/** The bytes `text` holds; a RangeError where it holds what `toText` does
 * not write. */
export function fromText(text: string): Uint8Array {
  const out = new Uint8Array(Math.ceil((text.length * 14) / 8));
  let o = 0,
    acc = 0,
    bits = 0;
  const push = (v: number) => {
    acc = (acc << 7) | v;
    bits += 7;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = acc >> bits;
      acc &= (1 << bits) - 1;
    }
  };
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c < 128) {
      if (escape[c] >= 0) throw new RangeError("not the page's packed text");
      push(c);
      continue;
    }
    const e = c - FROM,
      at = e >> 7;
    if (e >= 0 && at < ESCAPED.length) {
      push(ESCAPED[at]);
      push(e & 127);
    } else if (c >= LAST && c < LAST + ESCAPED.length && k === text.length - 1) push(ESCAPED[c - LAST]);
    else throw new RangeError("not the page's packed text");
  }
  return out.subarray(0, o);
}
