import { defineConfig } from '@playwright/test';

// The app under test must already be running against a throwaway database.
export default defineConfig({
  testDir: 'tests',
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: process.env.BASE_URL || 'http://127.0.0.1:4188',
    viewport: { width: 1440, height: 900 },
    channel: process.env.CI ? undefined : 'chrome',
    trace: 'retain-on-failure',
  },
});
