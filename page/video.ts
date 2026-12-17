// A film as a video, made in the browser: its pictures encoded by WebCodecs,
// in an MP4 file of mp4.ts.

import type { Film } from "./film.ts";
import { mp4 } from "./mp4.ts";
import { draw, SIZE, type Look } from "./picture.ts";

/** GitHub takes a video of 10 MB, which most films are under: a long one has fewer bits for each second. */
const VIDEO = { scale: 1.5, perSecond: 30, mostBits: 72e6, mostBitsPerSecond: 600_000, keyEvery: 60 };
/** H.264 High at level 4, which any player opens, else VP9. */
const CODECS = [
  ["avc1.640028", "avc1"],
  ["vp09.00.40.08", "vp09"],
] as const;

/** The video of a film, as an MP4 file. `progress` is told how far it is, from 0 to 1. */
export async function videoOf(
  film: Film,
  look: Look,
  progress: (part: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  const width = SIZE.width * VIDEO.scale,
    height = SIZE.height * VIDEO.scale;
  const bitrate = Math.round(Math.min(VIDEO.mostBitsPerSecond, VIDEO.mostBits / (film.length / 1000)));
  let chosen: { config: VideoEncoderConfig; entry: "avc1" | "vp09" } | undefined;
  if (typeof VideoEncoder !== "undefined")
    for (const [codec, entry] of CODECS) {
      const config: VideoEncoderConfig = { codec, width, height, bitrate, framerate: VIDEO.perSecond };
      if (entry === "avc1") config.avc = { format: "avc" };
      if ((await VideoEncoder.isConfigSupported(config).catch(() => null))?.supported) {
        chosen = { config, entry };
        break;
      }
    }
  if (!chosen) throw new Error("This browser cannot make a video: a recent Chrome or Edge can.");

  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { alpha: false })!;
  context.scale(VIDEO.scale, VIDEO.scale);
  const samples: { data: Uint8Array; key: boolean }[] = [];
  let description: Uint8Array | undefined;
  let colour: VideoColorSpaceInit | undefined;
  let failed: Error | undefined;
  let last = -1;
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      const desc = metadata?.decoderConfig?.description;
      if (desc && !description)
        description = ArrayBuffer.isView(desc)
          ? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength).slice()
          : new Uint8Array(desc as ArrayBuffer).slice();
      colour ??= metadata?.decoderConfig?.colorSpace;
      // The file shows its frames in the order they come: one that comes early would need a table more.
      if (chunk.timestamp <= last) failed ??= new Error("The browser's encoder changed the order of the frames.");
      last = chunk.timestamp;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, key: chunk.type === "key" });
    },
    error(e) {
      failed = e instanceof Error ? e : new Error(String(e));
    },
  });
  encoder.configure(chosen.config);
  const frames = Math.max(1, Math.ceil((film.length / 1000) * VIDEO.perSecond));
  const frameUs = 1e6 / VIDEO.perSecond;
  try {
    for (let i = 0; i < frames; i++) {
      signal.throwIfAborted();
      if (failed) throw failed;
      draw(context, film, Math.min((i / VIDEO.perSecond) * 1000, film.length), look);
      const frame = new VideoFrame(canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
      encoder.encode(frame, { keyFrame: i % VIDEO.keyEvery === 0 });
      frame.close();
      if (i % 10 === 0) {
        progress(i / frames);
        await turn();
      }
      while (encoder.encodeQueueSize > 8) await turn();
    }
    await encoder.flush();
    if (failed) throw failed;
    signal.throwIfAborted();
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
  if (chosen.entry === "avc1" && !description) throw new Error("The browser's encoder said nothing of its video.");
  const file = mp4(samples, { width, height, perSecond: VIDEO.perSecond, entry: chosen.entry, description, colour });
  return new Blob([file], { type: "video/mp4" });
}

/** Lets the page answer the person, also while another tab is in front, where a timer waits a second. */
function turn(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(undefined);
  });
}
