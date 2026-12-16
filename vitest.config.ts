import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Integration tests talk to real Postgres and Redis. Locally they come from .env.test; in CI from the workflow env.
if (existsSync('.env.test')) process.loadEnvFile('.env.test');

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['{apps,packages}/*/src/**/*.test.{ts,tsx}'],
          exclude: ['**/*.int.test.ts', '**/node_modules/**'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['{apps,packages}/*/{src,test}/**/*.int.test.ts'],
          environment: 'node',
          env: { NODE_ENV: 'test' },
          globalSetup: ['vitest.integration-setup.ts'],
          // One shared database: files must not run in parallel or one file's cleanup wipes another's data.
          // This means one worker at a time; each file still gets a fresh process (`isolate` defaults to true).
          fileParallelism: false,
          pool: 'forks',
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
      {
        // Kills worker processes and cuts database and Redis connections; slow, so run on its own (npm run test:chaos).
        test: {
          name: 'chaos',
          include: ['{apps,packages}/*/test/**/*.chaos.test.ts'],
          environment: 'node',
          env: { NODE_ENV: 'test' },
          globalSetup: ['vitest.integration-setup.ts'],
          fileParallelism: false,
          pool: 'forks',
          testTimeout: 180_000,
          hookTimeout: 60_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['{apps,packages}/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.*', '**/main.ts', '**/server.ts', 'apps/web/**'],
      reporter: ['text-summary', 'lcov'],
    },
  },
});
