import { fromText, toText } from "../lib/packing.ts";

const stream = (bytes: Uint8Array, through: CompressionStream | DecompressionStream) =>
  new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(through));

/** The text gzip packed in `bytes`. */
export const inflate = (bytes: Uint8Array) => stream(bytes, new DecompressionStream("gzip")).text();

/** The JSON a page's data element holds. */
export const unpack = (text: string) => inflate(fromText(text));

/** `text` packed for a page's data element, as the build and an export
 * write it. */
export async function pack(text: string): Promise<string> {
  return toText(
    new Uint8Array(await stream(new TextEncoder().encode(text), new CompressionStream("gzip")).arrayBuffer()),
  );
}

/** The bytes in base64 `text`, as the viewer holds the page's template. */
export function fromBase64(text: string): Uint8Array {
  const bin = atob(text),
    bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
