// Runs the live page on a machine made up for it (test/fixture/live.ts),
// whose sessions of both hosts write their transcripts as it runs.
//   node scripts/probe/live.ts watch [--sessions N] [--pace SECONDS] [--port N]
//       serves the page, to look at, until it is stopped
//   node scripts/probe/live.ts timing [--events N]
//       how long after it is written each event shows, and whether the calls
//       shown are those of the timeline of the same time
//   node scripts/probe/live.ts soak [--minutes N] [--start MEGABYTES]
//       the command's memory and processor time while 20 sessions work and a
//       page looks, then once none does
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { PageData } from "../../lib/data.ts";
import { durationInWords } from "../../lib/duration.ts";
import { serveLive } from "../../lib/live.ts";
import { shortId } from "../../lib/data-rules.ts";
import { followPage } from "../../lib/page-server.ts";
import { Work, scene } from "../../test/fixture/live-work.ts";
import { LiveMachine, QUERY } from "../../test/fixture/live.ts";
import { setEnv } from "../../test/fixture/env.ts";
import { launchBrowser } from "./browser.ts";

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    sessions: { type: "string", default: "5" },
    /** How long an agent takes from one thing to the next, on average. */
    pace: { type: "string", default: "4" },
    port: { type: "string", default: "0" },
    events: { type: "string", default: "200" },
    minutes: { type: "string", default: "20" },
    start: { type: "string", default: "200" },
  },
});

/** Runs `f` on a machine of its own. */
async function onMachine(f: (machine: LiveMachine) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-live-"));
  const machine = new LiveMachine(dir);
  const undo = setEnv({ ...machine.env, PLEXUS_HOME: path.join(dir, "plexus") });
  try {
    await f(machine);
  } finally {
    undo();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function watch(): Promise<void> {
  const sessions = Number(args.sessions),
    pace = Number(args.pace);
  await onMachine(async (machine) => {
    const work = scene(machine, sessions, Date.now());
    machine.clock = Date.now;
    const served = await serveLive({ port: Number(args.port), beside: [machine.plugin], cwd: machine.root });
    console.log(served.url);
    const timer = pace && sessions ? setInterval(() => work.next(), (pace * 1000) / sessions) : null;
    await new Promise((done) => process.once("SIGINT", done).once("SIGTERM", done));
    if (timer) clearInterval(timer);
    await served.close();
  });
}

/** What the page showed, noted in it: when each thing was first there, and
 * each call as it last was; and the calls listed at the end, from the top. */
interface Seen {
  at: Record<string, number>;
  calls: Record<string, { time: string; took: string; tool: string; is: string }>;
  list: string[];
}

/** Notes what the page shows, as it changes: it runs in the page. */
function noting(): void {
  const seen: Seen = { at: {}, calls: {}, list: [] };
  (window as unknown as { seen: Seen }).seen = seen;
  const note = (what: string) => (seen.at[what] ??= Date.now());
  const look = () => {
    const rows = [...document.querySelectorAll<HTMLElement>(".calls tr[data-id]")];
    seen.list = rows.map((row) => row.dataset.id!);
    for (const row of rows) {
      const id = row.dataset.id!,
        text = (part: string) => row.querySelector<HTMLElement>(part)?.textContent ?? "";
      note(`call ${id}`);
      if (row.className !== "runs") note(`answer ${id} ${row.className !== "failed"}`);
      seen.calls[id] = {
        time: text(".at"),
        took: row.querySelector(".took")?.firstChild?.textContent ?? "",
        tool: text(".what b"),
        is: row.className,
      };
    }
    for (const card of document.querySelectorAll<HTMLElement>("[data-id].card, [data-id].subagent")) {
      note(`start ${card.dataset.id}`);
      if (card.classList.contains("rests")) note(`rests ${card.dataset.id}`);
      const said = card.querySelector(".said")?.lastChild?.textContent;
      if (said) note(`said ${card.dataset.id} ${said}`);
    }
  };
  new MutationObserver(look).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
}

const quantile = (all: number[], q: number) => [...all].sort((a, b) => a - b)[Math.floor((all.length - 1) * q)];
const report = (what: string, all: number[], within: number) => {
  if (!all.every((x) => x <= within)) process.exitCode = 1;
  console.log(
    `${what}: ${all.filter((x) => x <= within).length} of ${all.length} within ${within} s; ` +
      `median ${quantile(all, 0.5).toFixed(2)} s, 95 % ${quantile(all, 0.95).toFixed(2)} s, most ${Math.max(...all).toFixed(2)} s`,
  );
};

async function timing(): Promise<void> {
  const events = Number(args.events);
  await onMachine(async (machine) => {
    const since = Date.now() / 1000;
    const served = await serveLive({ port: 0, beside: [machine.plugin], cwd: machine.root });
    const browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1800, height: 1600 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(noting);
    await page.goto(served.url);
    await page.getByText("No agent is at work").waitFor();

    const work = new Work(machine, 8);
    work.numbered = true;
    while (work.written.length < events) {
      // As agents do: some things a moment apart, some later.
      await wait(100 + 700 * Math.random());
      work.next();
    }
    // Calls a plugin tells well before a transcript does.
    const told: { t: number; id: string }[] = [];
    const late = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        await wait(i * 900);
        const agent = machine.codex("lab");
        agent.prompt(`Count the orders (${i})`);
        await wait(2500);
        const t = machine.clock();
        machine.asked("orders", agent, `late_${i}`, "query");
        told.push({ t, id: `${agent.id}/told stores/databases/orders ${agent.session} query ${t / 1000}` });
        await wait(5000);
        agent.call(`late_${i}`, QUERY, { sql: "select 1" });
        await wait(300);
        machine.answered("orders", `late_${i}`);
        agent.answer(`late_${i}`, "1");
        agent.done(`Counted (${i}).`);
        return agent;
      }),
    );
    await wait(3000);
    const seen = await page.evaluate(() => (window as unknown as { seen: Seen }).seen);

    const missing: string[] = [];
    const took = (what: string, t: number) => {
      const at = seen.at[what];
      if (at === undefined) missing.push(what);
      return at === undefined ? Infinity : (at - t) / 1000;
    };
    const subagent = (id: string) => id.includes("/");
    const delays = work.written.slice(0, events).map((w) => {
      if (w.what === "call") return took(`call ${w.id}`, w.t);
      if (w.what === "answer") return took(`answer ${w.id} ${w.ok}`, w.t);
      if (w.what === "start") return took(`start ${w.id}`, w.t);
      if (w.what === "end" && subagent(w.agent)) return took(`rests ${w.agent}`, w.t);
      return took(`said ${w.agent} ${w.id}`, w.t);
    });
    console.log(`${late.length} sessions of a plugin's calls, 8 sessions of ${work.written.length} events`);
    report("events, from their line to the page", delays, 2);
    report(
      "calls a plugin told, from its server to the page",
      told.map(({ t, id }) => took(`call ${id}`, t)),
      3,
    );
    for (const what of missing) console.log(`  not seen: ${what}`);
    for (const e of errors) console.log(`  the page threw: ${e}`);

    await compare(seen, since, machine);
    await browser.close();
    await served.close();
  });
}

/** Compares the calls the page showed with those of the timeline built after
 * of the same time: which, in what order, for how long, and how they ended. */
async function compare(seen: Seen, since: number, machine: LiveMachine): Promise<void> {
  const app = await followPage({ since, port: 0, github: false, cwd: machine.root, all: true });
  const { origin, hash } = new URL(app.url);
  let data: PageData | null = null;
  for (let i = 0; i < 100; i++) {
    const got = (await (await fetch(`${origin}/data?${hash.slice(1)}`)).json()) as {
      data: PageData | null;
      whole: boolean;
    };
    data = got.data;
    if (got.whole && data) break;
    await wait(200);
  }
  await app.close();
  const d = data!;
  const clock = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const timeline: string[] = [];
  for (let i = 0; i < d.calls.length; i += 8) {
    const [start, tenths, , s, flags, tool] = d.calls.slice(i, i + 8);
    const words = flags & 4 ? "runs" : flags & 2 ? "failed after " : "";
    timeline.push(
      [
        d.sessions[s].id,
        clock.format((d.t0 + start) * 1000),
        d.tools[tool],
        words === "runs" ? words : words + durationInWords(tenths / 10),
      ].join(" | "),
    );
  }
  // One a plugin told gives its place to the transcript's.
  const keyOf = (id: string, c: Seen["calls"][string]) =>
    [shortId(id.split(":")[0], id.split(/[:/]/)[1]), c.time, c.tool, c.is === "runs" ? "runs" : c.took].join(" | ");
  const shown = Object.entries(seen.calls)
    .filter(([id]) => !id.includes("/told "))
    .map(([id, c]) => keyOf(id, c));
  const sorted = (all: string[]) => [...all].sort();
  const [a, b] = [sorted(shown), sorted(timeline)];
  const only = (from: string[], other: string[]) => {
    const left = [...other];
    return from.filter((k) => {
      const i = left.indexOf(k);
      if (i >= 0) left.splice(i, 1);
      return i < 0;
    });
  };
  console.log(
    `calls: ${a.length} on the live page, ${b.length} in the timeline, ${a.length - only(a, b).length} the same`,
  );
  if (only(a, b).length || only(b, a).length) process.exitCode = 1;
  for (const k of only(a, b)) console.log(`  the live page alone: ${k}`);
  for (const k of only(b, a)) console.log(`  the timeline alone:  ${k}`);
  // Their order: the list as it stood on the page, its last call first, and
  // the timeline's, of the calls that both hold.
  const both = (keys: string[], other: string[]) => {
    const alone = only(keys, other);
    return keys.filter((k) => !alone.includes(k));
  };
  const listed = seen.list
    .filter((id) => !id.includes("/told "))
    .map((id) => keyOf(id, seen.calls[id]))
    .reverse();
  const [mine, theirs] = [both(listed, timeline), both(timeline, listed)];
  const wrong = mine.findIndex((k, i) => k !== theirs[i]),
    same = mine.length > 0 && wrong < 0;
  if (!same) process.exitCode = 1;
  console.log(`the order of the ${mine.length} listed: ${same ? "the same" : "not the same"}`);
  if (wrong >= 0) console.log(`  the live page has ${mine[wrong]}, where the timeline has ${theirs[wrong]}`);
}

/** A process's memory, in megabytes, and processor time, in seconds. */
function usage(pid: number): { rss: number; cpu: number } {
  const [rss, time] = execFileSync("ps", ["-o", "rss=,time=", "-p", String(pid)], { encoding: "utf8" })
    .trim()
    .split(/\s+/);
  const cpu = time
    .replace("-", ":")
    .split(":")
    .reduce((n, x) => n * 60 + Number(x), 0);
  return { rss: Number(rss) / 1024, cpu };
}

async function soak(): Promise<void> {
  const minutes = Number(args.minutes),
    megabytes = Number(args.start);
  await onMachine(async (machine) => {
    // As fast as real transcripts grow while their agents work: a line every
    // two seconds for each session, of about 6 KB.
    const work = new Work(machine, 20, { answer: "All is well.\n".repeat(1300) });
    const big = work.workers[0].agent;
    while (fs.statSync(big.file).size < megabytes * 1e6) {
      const lines = fs.readFileSync(big.file, "utf8");
      if (lines.length < 4e6)
        for (let i = 0; i < 50; i++) {
          big.call(`old_${lines.length}_${i}`, "Read", { file_path: "src/cart.ts" });
          big.answer(`old_${lines.length}_${i}`, "All is well.\n".repeat(1300));
        }
      else fs.appendFileSync(big.file, lines.replaceAll("old_", `old${fs.statSync(big.file).size}_`));
    }
    const cli = path.resolve(import.meta.dirname, "../../bin/coding-agent-timeline.ts");
    const server = spawn(process.execPath, [cli, "live", "--plugin", "pharo", "--port", "0"], {
      cwd: machine.root,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const url = await new Promise<string>((done) => {
      let out = "";
      server.stdout.on("data", (b: Buffer) => {
        const at = /http\S+/.exec((out += b.toString()));
        if (at) done(at[0]);
      });
    });
    const steps = setInterval(() => work.next(), 100);
    const browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(url);
    const heap = await page.context().newCDPSession(page);
    const from = Date.now(),
      samples: { t: number; rss: number; cpu: number; heap: number }[] = [];
    const size = () => work.workers.reduce((n, w) => n + fs.statSync(w.agent.file).size, 0) / 1e6;
    const before = size();
    console.log(`the first transcript is of ${(fs.statSync(big.file).size / 1e6).toFixed(0)} MB`);
    const sampled = async (until: number) => {
      while (Date.now() < until) {
        await wait(5000);
        const { usedSize } = await heap.send("Runtime.getHeapUsage").catch(() => ({ usedSize: 0 }));
        samples.push({ t: (Date.now() - from) / 60000, ...usage(server.pid!), heap: usedSize / 1048576 });
        if (samples.length % 12 === 0) {
          const s = samples.at(-1)!;
          console.log(
            `minute ${s.t.toFixed(0)}: ${s.rss.toFixed(0)} MB, the page's ${s.heap.toFixed(0)} MB, ${s.cpu.toFixed(1)} s of processor`,
          );
        }
      }
    };
    const part = (a: number, b: number) => {
      const of = samples.filter((s) => s.t > a && s.t <= b);
      const mean = (k: "rss" | "heap") => of.reduce((n, s) => n + s[k], 0) / of.length;
      return {
        rss: mean("rss"),
        heap: mean("heap"),
        cpu: (100 * (of.at(-1)!.cpu - of[0].cpu)) / ((of.at(-1)!.t - of[0].t) * 60),
      };
    };
    await sampled(from + minutes * 60_000);
    const [early, last] = [part(minutes / 4, minutes / 2), part((minutes * 3) / 4, minutes + 1)];
    console.log(`grown by ${(size() - before).toFixed(0)} MB, ${work.written.length} events`);
    const change = (k: "rss" | "heap") =>
      `${early[k].toFixed(0)} MB, then ${last[k].toFixed(0)} MB, ${((100 * (last[k] - early[k])) / early[k]).toFixed(1)} %`;
    console.log(
      `the server's memory, minutes ${minutes / 4} to ${minutes / 2} and the last ${minutes / 4}: ${change("rss")}`,
    );
    console.log(`the page's: ${change("heap")}`);
    console.log(`the server's processor, a page open: ${last.cpu.toFixed(2)} % of one`);
    await browser.close();
    // It looks a while longer, for a page that comes back.
    await wait(45_000);
    const idle = usage(server.pid!),
      at = Date.now();
    await wait(Math.min(5, minutes / 4) * 60_000);
    const after = usage(server.pid!);
    console.log(
      `with no page open, the sessions at work: ${((100 * (after.cpu - idle.cpu)) / ((Date.now() - at) / 1000)).toFixed(2)} % of one processor, ${after.rss.toFixed(0)} MB`,
    );
    clearInterval(steps);
    const ended = new Promise((done) => server.once("exit", (code) => done(code)));
    const stop = Date.now();
    server.kill("SIGTERM");
    console.log(`stopped with ${String(await ended)} in ${Date.now() - stop} ms`);
  });
}

switch (positionals[0]) {
  case "watch":
    await watch();
    break;
  case "timing":
    await timing();
    break;
  case "soak":
    await soak();
    break;
  default:
    console.error("usage: node scripts/probe/live.ts watch | timing | soak; the file's start says what each takes");
    process.exitCode = 2;
}
