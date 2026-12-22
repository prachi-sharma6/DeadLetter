import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// End-to-end tests run the production build: the API (apps/api/dist) serving the built dashboard (apps/web/dist) with
// its in-process worker, against the test database and Redis (.env.test locally, workflow env in CI).
const root = fileURLToPath(new URL('../..', import.meta.url));
if (existsSync(`${root}.env.test`)) process.loadEnvFile(`${root}.env.test`);

const PORT = 4100;
export const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // Reduced motion: accessibility checks measure the settled page, not text mid fade-in.
  use: { baseURL: BASE_URL, trace: 'retain-on-failure', screenshot: 'only-on-failure', reducedMotion: 'reduce' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node --enable-source-maps apps/api/dist/server.js',
    cwd: root,
    url: `${BASE_URL}/api/health/live`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'warn',
      PORT: String(PORT),
      APP_ORIGIN: BASE_URL,
      WEB_DIST_DIR: 'apps/web/dist',
      RUN_WORKER: 'true',
      RATE_LIMITS: 'off',
      PASSWORD_BREACH_CHECK: 'off', // no calls to the real breach service from tests
      DATABASE_URL: process.env.DATABASE_URL ?? '',
      REDIS_URL: process.env.REDIS_URL ?? '',
    },
  },
});
