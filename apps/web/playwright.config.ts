import { defineConfig, devices } from '@playwright/test';

/** E2E + visual gates. Assumes the stack is up (pnpm infra:up) and the web app is running on :3000 with a worker. */
export default defineConfig({
  testDir: './e2e',
  outputDir: '../../.artifacts/playwright',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000', trace: 'retain-on-failure', ...devices['Desktop Chrome'] },
  webServer: process.env.E2E_BASE_URL ? undefined : { command: 'pnpm dev', url: 'http://localhost:3000/api/health', reuseExistingServer: true, timeout: 120_000 },
});
