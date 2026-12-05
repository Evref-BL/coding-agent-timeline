// The page tests: test/page/*.test.ts, each test in a fresh context of its
// own. UPDATE_EXPECTED=1 runs them in one worker, as it rewrites page.json.
import { defineConfig } from "@playwright/test";

const UPDATE = process.env.UPDATE_EXPECTED === "1";
const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "test/page",
  testMatch: "*.test.ts",
  outputDir: "test-results",
  fullyParallel: true,
  ...(UPDATE ? { workers: 1 } : {}),
  retries: 0,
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
