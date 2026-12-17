/**
 * Keeps what is shared by a link, and gives it to who knows its name. It cannot
 * read it: its key is in the link, after `#`, which no browser sends. A page of
 * the service's own opens the links. What the service was sent is never a page.
 *
 * A tool of its own can run it with its own page: see `README.md`.
 */
import { DurableObject } from "cloudflare:workers";
import { daysKept, isLocal, keptName, mostBytes } from "../lib/share-rules.ts";

/** What the Worker's configuration binds. */
export interface Env {
  KEPT: DurableObjectNamespace<Kept>;
  /** How many parts an address may share in a minute. */
  LIMIT: RateLimit;
  /** What lets who runs the service stop any link, if it was given one. */
  OPERATOR?: string;
}

/** The size that is counted as one by `LIMIT`, and stored as one: a stored value has at most 2 MB. */
const partBytes = 1024 * 1024;
const partNames = Array.from({ length: Math.ceil(mostBytes / partBytes) }, (_, n) => `part ${n}`);

/** One thing shared, until it is stopped or its time is over. */
export class Kept extends DurableObject<Env> {
  protected msKept = daysKept * 86_400_000;

  /** Until when it is kept, or nothing: another does not take its place, even once it is stopped. */
  async keep(content: ArrayBuffer, stop: string): Promise<number | undefined> {
    const { storage } = this.ctx;
    if ((await storage.get("until")) !== undefined) return undefined;
    const until = Date.now() + this.msKept;
    const parts = partNames
      .slice(0, Math.ceil(content.byteLength / partBytes))
      .map((name, n) => [name, content.slice(n * partBytes, (n + 1) * partBytes)]);
    await Promise.all([storage.put({ ...Object.fromEntries(parts), stop, until }), storage.setAlarm(until)]);
    return until;
  }

  async content(): Promise<ArrayBuffer | undefined> {
    const { storage } = this.ctx;
    // The alarm can be late.
    if (((await storage.get<number>("until")) ?? 0) <= Date.now()) return undefined;
    const stored = await storage.get<ArrayBuffer>(partNames);
    const parts = partNames.flatMap((name) => stored.get(name) ?? []);
    return parts.length === 0 ? undefined : new Blob(parts).arrayBuffer();
  }

  /** The status that says what became of it. */
  async stop(stop: string): Promise<204 | 403 | 404> {
    const { storage } = this.ctx;
    const own = await storage.get<string>("stop");
    if (own === undefined) return 404;
    if (!same(stop, own) && !same(stop, this.env.OPERATOR ?? "")) return 403;
    // Its name stays taken: who has the link could put something of theirs under it.
    await storage.delete(partNames);
    return 204;
  }

  /** Its time is over: only its name stays taken. Cloudflare calls it again if it fails. */
  override async alarm(): Promise<void> {
    await this.ctx.storage.delete([...partNames, "stop"]);
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const answer = await answerTo(request, env).catch((error: unknown) => {
      console.error(error);
      return says(503, "The service cannot keep or give anything now. Try again later.");
    });
    const origin = request.headers.get("origin");
    if (origin !== null && isOwnPage(origin)) {
      answer.headers.set("access-control-allow-origin", origin);
      answer.headers.set("access-control-allow-methods", "PUT, DELETE");
      answer.headers.set("access-control-allow-headers", "authorization");
      answer.headers.set("access-control-max-age", "86400");
    }
    answer.headers.set("vary", "origin");
    return answer;
  },
} satisfies ExportedHandler<Env>;

async function answerTo(request: Request, { KEPT, LIMIT }: Env): Promise<Response> {
  const [, folder, name = "", ...rest] = new URL(request.url).pathname.split("/");
  if (folder !== "kept" || !keptName.test(name) || rest.length > 0) return says(404, "Nothing here.");
  const kept = KEPT.getByName(name);
  const stop = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  switch (request.method) {
    case "OPTIONS":
      return new Response(null, { status: 204 });
    case "GET": {
      const content = await kept.content();
      return content === undefined
        ? says(404, "This link opens nothing: it was stopped, its time is over, or it is not the right one.")
        : new Response(content, { headers: { ...headers, "content-type": "application/octet-stream" } });
    }
    case "PUT": {
      if (stop === undefined || stop.length < 32) return says(401, "What is shared comes with what stops it.");
      const length = Number(request.headers.get("content-length") ?? NaN);
      if (!(length > 0)) return says(411, "What is shared says how long it is.");
      if (length > mostBytes) return says(413, "This is too much for a link.");
      const key = networkOf(request.headers.get("cf-connecting-ip") ?? "");
      for (let counted = 0; counted < length; counted += partBytes)
        if (!(await LIMIT.limit({ key })).success)
          return says(429, "Too much was shared from here. Try again in a minute.");
      const until = await kept.keep(await request.arrayBuffer(), stop);
      return until === undefined
        ? says(409, "This name is taken.")
        : Response.json({ until }, { status: 201, headers });
    }
    case "DELETE": {
      const status = stop === undefined ? 403 : await kept.stop(stop);
      return status === 204
        ? new Response(null, { status })
        : says(status, status === 403 ? "Only who shared it can stop it." : "It is not shared.");
    }
    default:
      return says(405, "Something is shared, opened or stopped here.");
  }
}

/** Whether two secrets are the same, in a time that does not tell how near they are. */
function same(left: string, right: string): boolean {
  const [one, other] = [left, right].map((text) => new TextEncoder().encode(text));
  return one.byteLength === other.byteLength && crypto.subtle.timingSafeEqual(one, other);
}

/** An address, or the first half of an IPv6 one: who has one has all those that start so. */
function networkOf(address: string): string {
  if (!address.includes(":")) return address;
  // "::" stands for the zeros that are left out.
  const [start, end] = address.split("::").map((part) => part.split(":").filter(Boolean));
  const zeros = end === undefined ? [] : Array<string>(Math.max(0, 8 - start.length - end.length)).fill("0");
  return [...start, ...zeros, ...(end ?? [])].slice(0, 4).join(":");
}

/** A page on the machine of who opens it, from a server of theirs or from a
 * file, whose origin is "null". No other site shares from its visitors'
 * browsers, but for one that hides who it is behind that same "null". */
const isOwnPage = (origin: string): boolean =>
  origin === "null" || (URL.canParse(origin) && isLocal(new URL(origin).hostname));

const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

const says = (status: number, text: string): Response =>
  new Response(`${text}\n`, { status, headers: { ...headers, "content-type": "text/plain; charset=utf-8" } });
