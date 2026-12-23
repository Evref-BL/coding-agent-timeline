// What the pages served on this machine share: the timeline that follows
// (page-server.ts) and the live page (live.ts). They listen on 127.0.0.1
// alone, where any user of the machine reaches them: what the sessions hold
// goes only to who has the key that the page's address holds.

import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

/** A page served: its address, its key in it, and how to stop it. */
export interface Served {
  url: string;
  close(): Promise<void>;
}

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function send(response: http.ServerResponse, status: number, type: string, body: string | Buffer): void {
  response.writeHead(status, { ...HEADERS, "content-type": `${type}; charset=utf-8` }).end(body);
}

/** A key no one guesses. */
export const newKey = (): string => crypto.randomBytes(18).toString("base64url");

/** The key a request gives: in its header, or for a stream of events, which
 * a browser opens without one, in its address. */
export const keyGiven = (request: http.IncomingMessage, url: URL): string | null =>
  /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? url.searchParams.get("key");

/** Whether a key given is the key, in a time that does not tell how much of it is. */
export function isKey(given: string | null, key: string): boolean {
  if (given === null) return false;
  const [a, b] = [Buffer.from(given), Buffer.from(key)];
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** The pages that look: each holds a stream of events open. */
export class Looking {
  private readonly pages = new Set<http.ServerResponse>();
  private beat: NodeJS.Timeout | null = null;

  get size(): number {
    return this.pages.size;
  }

  /** Opens a stream; `gone` is called as its page leaves. */
  add(request: http.IncomingMessage, response: http.ServerResponse, gone: () => void = () => {}): void {
    response.writeHead(200, { ...HEADERS, "content-type": "text/event-stream" });
    response.write("\n");
    this.pages.add(response);
    // A comment now and then keeps the stream open through what would close
    // an idle one, and finds a page gone without a word.
    this.beat ??= setInterval(() => this.write(": still\n\n"), 20_000);
    request.on("close", () => {
      if (!this.pages.delete(response)) return;
      if (!this.pages.size) this.rest();
      gone();
    });
  }

  /** Tells one page, or every page, `data`, a line of text. A page that does
   * not take what it is told is let go: it opens a stream again once it does. */
  tell(data: string, page?: http.ServerResponse): void {
    this.write(`data: ${data}\n\n`, page);
  }

  private write(text: string, page?: http.ServerResponse) {
    for (const each of page ? [page] : this.pages)
      if (each.writableLength > MOST_WAITING) each.destroy();
      else each.write(text);
  }

  private rest() {
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
  }

  end(): void {
    this.rest();
    for (const page of this.pages) page.end();
    this.pages.clear();
  }
}
/** How much a page may leave waiting, in bytes, before it is let go: one
 * whose machine sleeps reads nothing, for hours. */
const MOST_WAITING = 8 << 20;

/** Listens on 127.0.0.1, on `port`, 0 for any free one; answers the origin
 * once it does, and how to stop. */
export async function listen(
  handle: (request: http.IncomingMessage, response: http.ServerResponse, url: URL) => void,
  port: number,
): Promise<{ origin: string; close(): Promise<void> }> {
  let host = "";
  const server = http.createServer((request, response) => {
    // A page of another site that made its name lead here is not this one's.
    if (request.headers.host !== host && request.headers.host !== host.replace("127.0.0.1", "localhost"))
      return send(response, 403, "text/plain", "Not this address");
    if (request.method !== "GET") return send(response, 405, "text/plain", "Only GET");
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://127.0.0.1");
    } catch {
      return send(response, 400, "text/plain", "Not an address");
    }
    handle(request, response, url);
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", fail);
      done();
    });
  });
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin: `http://${host}`,
    close: async () => {
      const ended = new Promise((done) => server.close(done));
      server.closeAllConnections();
      await ended;
    },
  };
}
