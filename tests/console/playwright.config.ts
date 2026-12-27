import { defineConfig } from '@playwright/test';

// The installed Chrome, so there is no browser to download. run.py starts the system first.
export default defineConfig({
  testDir: '.',
  outputDir: 'results',
  workers: 1, // the tests share one system
  timeout: 30_000,
  forbidOnly: !!process.env.CI,
  retries: 0, // a test that passes only sometimes has to be repaired
  reporter: 'list',
  use: {
    actionTimeout: 10_000,
    baseURL: 'http://localhost:18090',
    channel: 'chrome',
    locale: 'en-US',
    timezoneId: 'America/New_York', // far from UTC, so a date in the time of the device would show
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
