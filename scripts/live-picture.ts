// Draws docs/live-page.png and docs/live-page-dark.png, the live page's
// pictures: the made-up machine of the tests at work, served by the page's
// own server at a moment that is always the same.
//   npm run docs:live
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serveLive } from "../lib/live.ts";
import { setEnv } from "../test/fixture/env.ts";
import { LiveMachine, QUERY } from "../test/fixture/live.ts";
import { scene } from "../test/fixture/live-work.ts";
import { STEADY, launchBrowser } from "./probe/browser.ts";

const NOW = Date.parse("2026-11-02T10:24:30Z");
const SESSIONS = 9;

const browser = await launchBrowser(STEADY);
try {
  for (const colorScheme of ["light", "dark"] as const) {
    // A machine for each, as the messages come after the page is open.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cat-live-picture-"));
    const machine = new LiveMachine(root),
      undo = setEnv(machine.env);
    let now = NOW;
    const work = scene(machine, SESSIONS, now);
    machine.clock = () => now;
    const served = await serveLive({
      cwd: root,
      port: 0,
      every: 50,
      beside: [machine.plugin],
      now: () => now / 1000,
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        locale: "en-GB",
        timezoneId: "UTC",
        colorScheme,
      });
      // Its time stands still, and each message stops halfway.
      await page.clock.setFixedTime(now);
      await page.addInitScript(() => {
        // oxlint-disable-next-line typescript/unbound-method -- called with its element below
        const { animate } = Element.prototype;
        Element.prototype.animate = function (...given) {
          const going = animate.apply(this, given);
          going.pause();
          going.currentTime = Number(going.effect!.getTiming().duration) * 0.45;
          return going;
        };
      });
      await page.goto(served.url);
      await page
        .locator(".card")
        .nth(SESSIONS - 1)
        .waitFor();
      now += 1000;
      await page.clock.setFixedTime(now);
      // One agent asks a database, another hears from the person.
      const [asks, hears] = [work.workers[4].agent, work.workers[1].agent];
      asks.call("shown", QUERY, { sql: "select sum(price) from orders" });
      machine.asked("orders", asks, "shown", "query");
      hears.prompt("Now do the same for the credit notes");
      await page.locator(".message").nth(1).waitFor();
      // The dots of who works beat: they rest too.
      await page.addStyleTag({ content: "* { animation: none !important; transition: none !important; }" });
      await page.waitForTimeout(300);
      await page.screenshot({
        path: path.resolve(import.meta.dirname, `../docs/live-page${colorScheme === "dark" ? "-dark" : ""}.png`),
      });
      await page.close();
    } finally {
      await served.close();
      undo();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
