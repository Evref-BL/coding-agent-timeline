/**
 * Shares something by a link, for a page or a tool to use. What is shared is
 * encrypted here, and what opens it is in the link after `#`, which a browser
 * sends to nobody: the service, `share/service.ts`, keeps what it cannot read.
 */
import { mostBytes, serviceAt } from "../lib/share-rules.ts";
export { daysKept, mostBytes, serviceAt } from "../lib/share-rules.ts";

/** A link, and what the service asks for to stop it, which the link does not tell. */
export interface Shared {
  link: string;
  stop: string;
  /** When the service stops it, in milliseconds since 1970. */
  until: number;
}

/** A link with what it is called, as a page lists those it shared. */
export interface NamedLink extends Shared {
  title: string;
}

// No other mark: GitHub leaves a "_" at the end of an address out of its link.
const marks = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const secretLength = 16;

/** What the first byte kept says. Another one when what is shared today could no longer be read. */
const format = 1;
const ivLength = 12;

/** Has `service` keep `content`, as JSON, for who has the link. */
export async function share(service: string, content: unknown, signal?: AbortSignal): Promise<Shared> {
  const at = serviceAt(service);
  if (at === null) throw new Error(`${service} is not a service's address.`);
  const secret = randomText(secretLength);
  const stop = randomText(32);
  const { name, key } = await openersOf(secret);
  const sealed = await seal(content, key);
  if (sealed.byteLength > mostBytes)
    throw new Error("This is too much for a link. Choose less of it, or save it as a page.");
  const link = `${at}/#${secret}`;
  const request = { method: "PUT", headers: { authorization: `Bearer ${stop}` }, body: sealed, signal };
  try {
    const { until } = (await (await ask(at, name, request)).json()) as { until: number };
    return { link, stop, until };
  } catch (error) {
    // It may have been kept already.
    if (signal?.aborted) stopSharing({ link, stop }).catch(() => {});
    throw error;
  }
}

/** Has the service delete what a link opens, if it still keeps it. */
export async function stopSharing({ link, stop }: Pick<Shared, "link" | "stop">): Promise<void> {
  const { origin, hash } = new URL(link);
  const { name } = await openersOf(hash.slice(1));
  await ask(origin, name, { method: "DELETE", headers: { authorization: `Bearer ${stop}` } }, [404]);
}

/** What a link opens, from what is after its `#`, for the page of the service
 * that keeps it. Anyone can share something: check that it is what you expect.
 * It is not read when it unpacks to more than `most` bytes: a small link can be
 * made to fill the memory. */
export async function opened(secret: string, most = 512 * 1024 * 1024): Promise<unknown> {
  if (!/^[A-Za-z0-9]*$/.test(secret) || secret.length !== secretLength)
    throw new Error("This link is not whole. Copy all of it.");
  const { name, key } = await openersOf(secret);
  const answer = await ask(location.origin, name, {});
  return unseal(await answer.arrayBuffer(), key, most);
}

async function ask(service: string, name: string, request: RequestInit, expected: number[] = []): Promise<Response> {
  const { host } = new URL(service);
  const answer = await fetch(`${service}/kept/${name}`, request).catch((error: Error) => {
    throw error.name === "AbortError" ? error : new Error(`${host} did not answer. Try again later.`);
  });
  if (!answer.ok && !expected.includes(answer.status)) {
    // Cloudflare answers with pages of its own when the service cannot.
    const own = answer.headers.get("content-type")?.startsWith("text/plain") ?? false;
    const said = own ? (await answer.text()).trim() : "";
    throw new Error(said || `${host} cannot answer now (${answer.status}). Try again later.`);
  }
  return answer;
}

function randomText(length: number): string {
  let text = "";
  while (text.length < length) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // The bytes over the last whole turn would make the first marks likelier.
    if (byte < 256 - (256 % marks.length)) text += marks[byte % marks.length];
  }
  return text;
}

/** What names it in the service, and its key: the name does not tell the key. */
async function openersOf(secret: string): Promise<{ name: string; key: CryptoKey }> {
  const bytes = new TextEncoder().encode(secret);
  const from = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveBits", "deriveKey"]);
  const way = (info: string) => ({
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(),
    info: new TextEncoder().encode(info),
  });
  const name = new Uint8Array(await crypto.subtle.deriveBits(way("name"), from, 128));
  return {
    name: Array.from(name, (byte) => byte.toString(16).padStart(2, "0")).join(""),
    key: await crypto.subtle.deriveKey(way("key"), from, { name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]),
  };
}

async function seal(content: unknown, key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  const packed = await through(new Blob([JSON.stringify(content)]), new CompressionStream("deflate-raw"));
  const iv = crypto.getRandomValues(new Uint8Array(ivLength));
  const hidden = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, packed));
  const sealed = new Uint8Array(1 + ivLength + hidden.length);
  sealed.set([format]);
  sealed.set(iv, 1);
  sealed.set(hidden, 1 + ivLength);
  return sealed;
}

async function unseal(sealed: ArrayBuffer, key: CryptoKey, most: number): Promise<unknown> {
  if (new Uint8Array(sealed)[0] !== format)
    throw new Error("This page is older than what the link opens. Reload the page.");
  const iv = sealed.slice(1, 1 + ivLength);
  const packed = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, sealed.slice(1 + ivLength)).catch(() => {
    throw new Error("What this link opens was damaged.");
  });
  try {
    const bytes = await through(new Blob([packed]), new DecompressionStream("deflate-raw"), most);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("What this link opens cannot be read.");
  }
}

function through(bytes: Blob, stream: CompressionStream | DecompressionStream, most = Infinity): Promise<ArrayBuffer> {
  let length = 0;
  const counted = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(part, next) {
      length += part.byteLength;
      if (length > most) throw new Error("It is too large.");
      next.enqueue(part);
    },
  });
  return new Response(bytes.stream().pipeThrough(stream).pipeThrough(counted)).arrayBuffer();
}

/**
 * Copies a text that is not known yet, and says whether it could. Call it as
 * the button is pressed: Safari lets nothing be copied later.
 */
export function copyLater(text: Promise<string>): Promise<boolean> {
  const blob = text.then((text) => new Blob([text], { type: "text/plain" }));
  // Who waits for the text says what went wrong.
  blob.catch(() => {});
  try {
    // oxlint-disable-next-line eslint/no-restricted-properties -- it copies a text
    return navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

/** The links shared from a page, which it keeps in `storage` under `place`:
 * nothing else knows how to stop them. */
export interface Links {
  /** Those that are not over, the last shared first. */
  known(): NamedLink[];
  /** Whether it will be known when the page is opened again: the storage can be full, or off. */
  keep(link: NamedLink): boolean;
  drop(link: Pick<NamedLink, "link">): void;
}

/** Whether it was kept as a link is: another page can write to the same storage. */
function isLink(kept: unknown): kept is NamedLink {
  const { title, link, stop, until } = (kept ?? {}) as Partial<Record<keyof NamedLink, unknown>>;
  return (
    [title, link, stop].every((text) => typeof text === "string") &&
    typeof until === "number" &&
    URL.canParse(link as string) &&
    serviceAt(new URL(link as string).origin) !== null
  );
}

export function linksIn(storage: Pick<Storage, "getItem" | "setItem">, place: string): Links {
  let unstored: NamedLink[] = [];
  // Read again each time: another tab may have shared one meanwhile.
  const stored = (): NamedLink[] => {
    try {
      const links = JSON.parse(storage.getItem(place) ?? "[]") as unknown;
      return Array.isArray(links) ? links.filter(isLink) : [];
    } catch {
      return [];
    }
  };
  const store = (links: NamedLink[]): boolean => {
    try {
      storage.setItem(place, JSON.stringify(links));
      return true;
    } catch {
      return false;
    }
  };
  const going = (links: NamedLink[]) => links.filter(({ until }) => until > Date.now());
  return {
    known: () => going([...unstored, ...stored()]),
    keep(link) {
      const remembered = store([link, ...going(stored())]);
      if (!remembered) unstored = [link, ...unstored];
      return remembered;
    },
    drop({ link }) {
      const others = (links: NamedLink[]) => links.filter((each) => each.link !== link);
      unstored = others(unstored);
      store(others(stored()));
    },
  };
}
