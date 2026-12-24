import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/smoke',
  globalSetup: './tools/test-lock.mjs',
  testMatch: 'electronDroid.smoke.spec.ts',
  timeout: 180_000,
  workers: 1,
  fullyParallel: false,
  reporter: 'list',
  use: { trace: 'off', screenshot: 'off', video: 'off' },
});
