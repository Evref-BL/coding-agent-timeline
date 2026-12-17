// An MP4 file of one video track, as ISO/IEC 14496-12 and 14496-15 say: the
// header first, so that a player starts at once, then the samples, all in one
// chunk. A video library would weigh more than the whole viewer; this writes
// the few boxes one track needs.

const TIMESCALE = 90_000;

type Bytes = Uint8Array | number[];
const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const u32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const ascii = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const zeros = (n: number) => Array.from({ length: n }, () => 0);

function join(parts: Bytes[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
const box = (type: string, ...parts: Bytes[]) => {
  const body = join(parts);
  return join([u32(body.length + 8), ascii(type), body]);
};
/** A box with a version and flags. */
const full = (type: string, version: number, flags: number, ...parts: Bytes[]) =>
  box(type, [version, ...u32(flags).slice(1)], ...parts);
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32);

/** The colours an encoder says its pictures are in, as WebCodecs names them. */
export interface Colour {
  primaries?: string | null;
  transfer?: string | null;
  matrix?: string | null;
  fullRange?: boolean | null;
}
// Their codes, as ISO/IEC 23091-2 gives them. One not told is BT.709's.
const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const TRANSFER: Record<string, number> = {
  bt709: 1,
  smpte170m: 6,
  linear: 8,
  "iec61966-2-1": 13,
  pq: 16,
  hlg: 18,
};
const MATRIX_OF: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, "bt2020-ncl": 9 };

interface Track {
  /** Its frames a second. */
  perSecond: number;
  width: number;
  height: number;
  entry: "avc1" | "vp09";
  description?: Uint8Array;
  /** A VP9 track's colours: an AVC track's are in its description. */
  colour?: Colour;
}

/** An MP4 file of one video track, its samples one frame each at the video's rate. */
export function mp4(
  samples: { data: Uint8Array; key: boolean }[],
  { width, height, perSecond, entry, description, colour = {} }: Track,
) {
  const delta = TIMESCALE / perSecond;
  const ms = Math.round((samples.length * 1000) / perSecond);
  const config =
    entry === "avc1"
      ? box("avcC", description!)
      : // VP9 profile 0 at level 4, 8 bits, 4:2:0, in the encoder's colours.
        full(
          "vpcC",
          1,
          0,
          [
            0,
            40,
            (8 << 4) | (1 << 1) | (colour.fullRange ? 1 : 0),
            PRIMARIES[colour.primaries ?? ""] ?? 1,
            TRANSFER[colour.transfer ?? ""] ?? 1,
            MATRIX_OF[colour.matrix ?? ""] ?? 1,
          ],
          u16(0),
        );
  const sampleEntry = box(
    entry,
    zeros(6),
    u16(1),
    zeros(16),
    u16(width),
    u16(height),
    u32(0x480000),
    u32(0x480000),
    zeros(4),
    u16(1),
    zeros(32),
    u16(0x18),
    u16(0xffff),
    config,
  );
  const keys = samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const table = (offset: number) =>
    box(
      "stbl",
      full("stsd", 0, 0, u32(1), sampleEntry),
      full("stts", 0, 0, u32(1), u32(samples.length), u32(delta)),
      full("stss", 0, 0, u32(keys.length), ...keys.map(u32)),
      full("stsc", 0, 0, u32(1), u32(1), u32(samples.length), u32(1)),
      full("stsz", 0, 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.data.length))),
      full("stco", 0, 0, u32(1), u32(offset)),
    );
  const movie = (offset: number) =>
    box(
      "moov",
      full("mvhd", 0, 0, zeros(8), u32(1000), u32(ms), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2)),
      box(
        "trak",
        full(
          "tkhd",
          0,
          3,
          zeros(8),
          u32(1),
          zeros(4),
          u32(ms),
          zeros(8),
          zeros(8),
          MATRIX,
          u32(width << 16),
          u32(height << 16),
        ),
        box(
          "mdia",
          full("mdhd", 0, 0, zeros(8), u32(TIMESCALE), u32(samples.length * delta), u16(0x55c4), u16(0)),
          full("hdlr", 0, 0, zeros(4), ascii("vide"), zeros(12), ascii("Video\0")),
          box(
            "minf",
            full("vmhd", 0, 1, zeros(8)),
            box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))),
            table(offset),
          ),
        ),
      ),
    );
  const type = box(
    "ftyp",
    ascii("isom"),
    u32(0x200),
    ascii("isomiso2"),
    ascii(entry === "avc1" ? "avc1" : "vp09"),
    ascii("mp41"),
  );
  // The chunk's offset is where the samples start, after the header, whose size does not depend on it.
  const header = type.length + movie(0).length + 8;
  const data = samples.reduce((sum, s) => sum + s.data.length, 0);
  return join([type, movie(header), u32(data + 8), ascii("mdat"), ...samples.map((s) => s.data)]);
}
