import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

const E2E_API_PORT = Number(process.env.E2E_API_PORT || 4274);
const E2E_UI_PORT = Number(process.env.E2E_UI_PORT || 5273);
const E2E_CACHE_DIR =
  process.env.MISE_MAKER_PW_CACHE_DIR ||
  path.join(os.tmpdir(), `mise-maker-pw-cache-${process.pid}`);
fs.mkdirSync(E2E_CACHE_DIR, { recursive: true });
process.env.MISE_MAKER_PW_CACHE_DIR = E2E_CACHE_DIR;

export default defineConfig({
  testDir: './e2e',
  globalTeardown: './e2e/global-teardown.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 35_000,
  expect: {
    timeout: 8_000,
  },
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: `http://127.0.0.1:${E2E_UI_PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  webServer: [
    {
      command: 'node --experimental-strip-types server/index.ts',
      url: `http://127.0.0.1:${E2E_API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 15_000,
      env: {
        ...process.env,
        STUDIO_API_PORT: String(E2E_API_PORT),
        MISE_MAKER_CACHE: E2E_CACHE_DIR,
        MISE_MAKER_LAUNCHER_MODE: '1',
      },
    },
    {
      command: `npx vite --host 127.0.0.1 --port ${E2E_UI_PORT} --strictPort`,
      url: `http://127.0.0.1:${E2E_UI_PORT}`,
      reuseExistingServer: false,
      timeout: 20_000,
      env: {
        ...process.env,
        STUDIO_API_PORT: String(E2E_API_PORT),
        STUDIO_UI_PORT: String(E2E_UI_PORT),
      },
    },
  ],
});
