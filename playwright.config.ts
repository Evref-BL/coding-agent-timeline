// The page tests: test/page/*.test.ts, each test in a fresh context of its
// own, on the template test/page/setup.ts builds first. UPDATE_EXPECTED=1
// runs them in one worker, as it rewrites page.json.
import { defineConfig } from "@playwright/test";

const UPDATE = process.env.UPDATE_EXPECTED === "1";
const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "test/page",
  testMatch: "*.test.ts",
  globalSetup: "./test/page/setup.ts",
  outputDir: "test-results",
  fullyParallel: true,
  ...(UPDATE ? { workers: 1 } : {}),
  retries: 0,
  // The tests that read the timeline's tooltips move the pointer over all of
  // it, which takes a minute on CI's runners.
  timeout: 120_000,
  forbidOnly: CI,
  reporter: CI ? [["github"], ["list"]] : "list",
  use: {
    browserName: "chromium",
    headless: true,
    viewport: { width: 1400, height: 900 },
    locale: "en-GB",
    timezoneId: "Europe/Paris",
    acceptDownloads: true,
    trace: "retain-on-failure",
  },
});
