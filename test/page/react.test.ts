// The React example of docs/embedding.md, run as written in a React host in
// Strict Mode, which runs each effect twice in development.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer, type Server } from "node:http";
import esbuild from "esbuild";
import { test, expect } from "@playwright/test";
import { generate, END } from "../../scripts/probe/generate.ts";

declare global {
  interface Window {
    reactReady: boolean;
    showData: (which: "fixture" | "generated" | "invalid") => void;
    unmountHost: () => void;
  }
}
const ROOT = path.resolve(import.meta.dirname, "../..");
let server: Server, url: string;

/** The documentation's React component, as its reader would copy it. */
function documented(): string {
  const doc = fs.readFileSync(path.join(ROOT, "docs/embedding.md"), "utf8");
  const blocks = [...doc.matchAll(/```tsx\n([\s\S]*?)```/g)];
  assert.equal(blocks.length, 1, "docs/embedding.md has one React example");
  return blocks[0][1];
}

test.beforeAll(async () => {
  const bundled = await esbuild.build({
    absWorkingDir: ROOT,
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "esnext",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
    stdin: {
      resolveDir: ROOT,
      loader: "tsx",
      contents: `
      import { Component, StrictMode, useEffect, useRef, useState } from "react";
      import { createRoot } from "react-dom/client";
      import { createTimeline, type Timeline } from "@evref-bl/coding-agent-timeline/viewer";
      ${documented()}
      const sets = {
        fixture: await (await fetch("/fixture")).json(),
        generated: await (await fetch("/generated")).json(),
        invalid: { v: -1 },
      };
      class Boundary extends Component<{ children: unknown }, { failed: string | null }> {
        state = { failed: null };
        static getDerivedStateFromError(error: Error) { return { failed: String(error) }; }
        render() { return this.state.failed ? <p id="failed">{this.state.failed}</p> : this.props.children; }
      }
      function Host() {
        const [data, setData] = useState<unknown>(sets.fixture);
        window.showData = (which) => setData(sets[which]);
        return <Boundary><AgentTimeline data={data} /></Boundary>;
      }
      const root = createRoot(document.getElementById("app")!);
      window.unmountHost = () => root.unmount();
      root.render(<StrictMode><Host /></StrictMode>);
      window.reactReady = true;
    `,
    },
  });
  const documents: Record<string, [string, string]> = {
    "/": [
      "text/html",
      `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/host.css"><div id="app"></div><script type="module" src="/host.js"></script>`,
    ],
    "/host.css": [
      "text/css",
      "body{margin:0} .split{display:flex;height:800px} .split>div{flex:1;min-width:0} .split>div:last-child{flex:0 0 420px}",
    ],
    "/host.js": ["text/javascript", bundled.outputFiles[0].text],
    "/fixture": [
      "application/json",
      fs.readFileSync(path.join(ROOT, "test/fixture/expected/forges/data.json"), "utf8"),
    ],
    "/generated": ["application/json", JSON.stringify(generate({ sessions: 40, seed: 3 }))],
  };
  server = createServer((request, response) => {
    const resource = documents[request.url ?? "/"];
    if (!resource) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'",
    );
    response.setHeader("content-type", resource[0]);
    response.end(resource[1]);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  url = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

test("the documented React component mounts, takes new data and unmounts in Strict Mode", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.clock.setFixedTime(new Date(END));
  await page.goto(url);
  await page.waitForFunction(() => window.reactReady);
  const main = page.locator(".split > div").first(),
    side = page.locator(".split > div").last();
  // One surface in each element, after Strict Mode made, destroyed and made
  // the timeline again.
  const owners = () =>
    page.evaluate(() => [...document.querySelectorAll(".split > div")].map((div) => div.children.length));
  await expect.poll(owners).toEqual([1, 1]);
  await expect
    .poll(() => main.locator("#tl").evaluate((canvas: HTMLCanvasElement) => canvas.height))
    .toBeGreaterThan(0);
  const before = await side.locator(".panel").innerText();
  await page.evaluate(() => {
    (window as unknown as { owner: Element }).owner = document.querySelector(".split > div")!.firstElementChild!;
  });

  // New data: the same surfaces, the new data's sessions.
  await page.evaluate(() => window.showData("generated"));
  await expect.poll(() => side.locator(".panel").innerText()).not.toBe(before);
  assert.equal(
    await page.evaluate(
      () =>
        (window as unknown as { owner: Element }).owner === document.querySelector(".split > div")!.firstElementChild,
    ),
    true,
  );
  assert.deepEqual(await owners(), [1, 1]);

  // Refused data: the component says so, and the timeline stays as it was.
  await page.evaluate(() => window.showData("invalid"));
  await expect(page.locator("[role=alert]")).toContainText("Invalid input");
  assert.equal(await page.locator("#failed").count(), 0);
  assert.deepEqual(await owners(), [1, 1]);
  await expect.poll(() => side.locator(".panel").innerText()).not.toBe(before);

  // A React unmount leaves no surface and no error behind.
  await page.evaluate(() => window.unmountHost());
  assert.equal(await page.evaluate(() => document.querySelectorAll("cat-viewer").length), 0);
  assert.deepEqual(errors, []);
});
